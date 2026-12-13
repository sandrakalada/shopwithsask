"use client";


import { db, type Order, type Shipment, type ShipmentStatus } from "./db";
import { requestSync, shopify } from "./sync";
import { exceptionShort } from "./courierStatus";
import { signedInUser, supabase } from "./supabase";

export const STATUS_LABEL: Record<ShipmentStatus, string> = {
  ready: "Created",
  picked_up: "In transit",
  delivered: "Delivered",
  returned: "Returned",
  cancelled: "Cancelled",
};

export const STATUS_TONE: Record<ShipmentStatus, string> = {
  ready: "bg-amber-100 text-amber-800",
  picked_up: "bg-sky-100 text-sky-800",
  delivered: "bg-emerald-100 text-emerald-800",
  returned: "bg-red-100 text-red-700",
  cancelled: "bg-sand text-taupe",
};

/** Status in the courier's own words when we have it (e.g. "In Transit", "Out For Delivery"), else ours. */
/** Bosta's own timeline steps (its app's step by step), in plain words. */
export const TIMELINE_LABEL: Record<string, string> = {
  new: "Order created", picked_up: "Picked up from you", in_transit: "In progress", out_for_delivery: "Out for delivery",
  delivered: "Delivered", out_for_return: "Coming back to you", returned_to_origin: "Returned to you", returned_to_business: "Returned to you",
  exception: "Not delivered", waiting_for_business_action: "Waiting for your decision", terminated: "Cancelled", lost: "Lost", damaged: "Damaged",
};
export const timelineLabel = (v?: string | null) => (v ? TIMELINE_LABEL[v] ?? v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "");
/** Current step of Bosta's timeline: the last one marked done. */
export const timelineNow = (s: { bosta_state?: Shipment["bosta_state"] }) => {
  const t = s.bosta_state?.timeline ?? [];
  for (let i = t.length - 1; i >= 0; i--) if (t[i].done) return t[i];
  return null;
};

/** Customer refused it and Bosta is bringing it back (still "picked up" until it reaches you). */
export const refusedReturning = (s: Pick<Shipment, "status" | "nok_status"> & { exceptions?: Shipment["exceptions"]; bosta_state?: Shipment["bosta_state"] }) => {
  if (!(s.status === "picked_up" || s.status === "ready") || /^delivered/i.test(s.nok_status ?? "")) return false;
  // Bosta's own answer (audited hourly) wins; the app's reading of the reasons is only a fallback
  if (s.bosta_state && typeof s.bosta_state.returning === "boolean") return s.bosta_state.returning;
  return (s.exceptions ?? []).some((e) => e.kind === "refused");
};
/** Bosta's tracking steps can be newer than its timeline (read every 15 min): e.g. back out for delivery after a failed try. */
const newerStep = (s: { nok_steps?: Shipment["nok_steps"]; bosta_state?: Shipment["bosta_state"] }) => {
  const now = timelineNow(s);
  const steps = (s.nok_steps ?? []).filter((x) => x.done && x.time);
  const last = steps.at(-1);
  if (!now?.date || !last?.time || new Date(last.time).getTime() <= new Date(now.date).getTime()) return null;
  // courier took it out again after a failed try
  if (/^picked up$/i.test(last.label ?? "") && steps.slice(0, -1).some((x) => /^exception$/i.test(x.label ?? ""))) return "Out for delivery again";
  return null;
};
export const statusText = (s: Pick<Shipment, "status" | "nok_status" | "nok_location"> & { exceptions?: Shipment["exceptions"]; bosta_state?: Shipment["bosta_state"]; nok_steps?: Shipment["nok_steps"] }) =>
  refusedReturning(s) ? ((s.exceptions ?? []).some((e) => e.kind === "refused") || /cancel|refus/i.test(s.bosta_state?.last_exception ?? "") ? "Refused · coming back" : "Coming back to you")
  : (s.status === "picked_up" || s.status === "ready") && newerStep(s) ? newerStep(s)! + (s.nok_location ? ` · last try: ${s.nok_location}` : "")
  : refusedReturning(s) ? ((s.exceptions ?? []).some((e) => e.kind === "refused") || /cancel|refus/i.test(s.bosta_state?.last_exception ?? "") ? "Refused · coming back" : "Coming back to you")
  // open shipment: follow Bosta's own timeline so the app says exactly what Bosta says
  : (s.status === "picked_up" || s.status === "ready") && !/^delivered/i.test(s.nok_status ?? "") && timelineNow(s) ? timelineLabel(timelineNow(s)!.value) + (timelineNow(s)!.desc ? ` · ${timelineNow(s)!.desc}` : "") : (s.nok_status && /^exception$/i.test(s.nok_status.trim()) ? exceptionShort(s.nok_location) : s.nok_status) || STATUS_LABEL[s.status];
/** Pill colour: red when the courier could not deliver. */
export const statusTone = (s: Pick<Shipment, "status" | "nok_status"> & { exceptions?: Shipment["exceptions"]; bosta_state?: Shipment["bosta_state"] }) =>
  refusedReturning(s) || s.status === "picked_up" && /exception|reschedul|unsuccess|fail/i.test(s.nok_status ?? "") ? "bg-red-100 text-red-700" : STATUS_TONE[s.status];

/** Courier tracking pages, so the tracking number can be sent to Shopify as a link. */
export function trackingUrl(courier: string, tracking: string) {
  const t = encodeURIComponent(tracking);
  if (courier === "Bosta") return `https://bosta.co/tracking-shipments?shipment-number=${t}`;
  if (courier === "Aramex") return `https://www.aramex.com/track/results?ShipmentNumber=${t}`;
  return undefined;
}

/** Saves on this device first (works offline) and uploads with the next sync. */
export async function saveShipment(s: Shipment) {
  const row = { ...s, updated_at: new Date().toISOString() };
  if (!row.created_by) row.created_by = signedInUser()?.email ?? null;
  await db.transaction("rw", db.shipments, db.outbox, async () => {
    await db.shipments.put(row);
    await db.outbox.add({ table: "shipments", row: row as unknown as Record<string, unknown>, created_at: row.updated_at });
  });
  requestSync(300);
  return row;
}

/** Marks the Shopify order as shipped with the tracking number. */
export async function sendToShopify(s: Shipment, notify: boolean) {
  if (!s.order_id) return null;
  const r = await shopify("fulfill-order", {
    orderId: s.order_id,
    tracking: { company: s.courier || undefined, number: s.tracking, url: trackingUrl(s.courier, s.tracking), notify },
  });
  await saveShipment({ ...s, shopify_fulfilled: true });
  return r;
}

export async function markPaidInShopify(orderId: string) {
  return shopify("mark-paid", { orderId });
}

/** Cash to collect: the order total when it is cash on delivery and not paid yet. */
export function codFor(o: Order) {
  const unpaid = o.financial_status === "PENDING" || o.financial_status === "PARTIALLY_PAID";
  return !o.cancelled_at && unpaid ? Number(o.total ?? 0) : 0;
}

export const contentsFor = (o: Order) =>
  o.line_items.map((l) => `${l.quantity}x ${l.title}${l.variant_title && l.variant_title !== "Default Title" ? ` (${l.variant_title})` : ""}`).join(", ");

export function newShipmentForOrder(o: Order): Shipment {
  const now = new Date().toISOString();
  const a = o.shipping_address ?? {};
  return {
    id: crypto.randomUUID(),
    order_id: o.id,
    order_name: o.name,
    courier: "Bosta",
    tracking: `SWS${o.name.replace(/\D/g, "")}`,
    status: "ready",
    cod_amount: codFor(o),
    pieces: 1,
    recipient: { name: a.name, phone: a.phone ?? o.phone ?? undefined, address1: a.address1, address2: a.address2, city: a.city, province: a.province },
    contents: contentsFor(o),
    note: o.note,
    shopify_fulfilled: false,
    created_at: now,
    updated_at: now,
  };
}

/** Manual parcels get a running number: SWM + date + 3 random digits. */
export function newManualShipment(): Shipment {
  const now = new Date();
  const ymd = now.toISOString().slice(2, 10).replace(/-/g, "");
  return {
    id: crypto.randomUUID(),
    order_id: null,
    order_name: null,
    courier: "Bosta",
    tracking: `SWM${ymd}${String(Math.floor(Math.random() * 900) + 100)}`,
    status: "ready",
    cod_amount: 0,
    pieces: 1,
    recipient: { city: "Cairo" },
    contents: "",
    note: null,
    shopify_fulfilled: false,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  };
}

/** A manual shipment shaped like an order, so the same label layout prints it. */
export function shipmentAsOrder(s: Shipment): Order {
  return {
    id: s.id,
    name: s.order_name ?? s.tracking,
    created_at: s.created_at,
    updated_at: s.updated_at,
    cancelled_at: null,
    financial_status: s.cod_amount > 0 ? "PENDING" : "PAID",
    fulfillment_status: null,
    payment_gateways: [],
    note: s.note,
    email: null,
    phone: s.recipient.phone ?? null,
    total: s.cod_amount,
    subtotal: s.cod_amount,
    shipping: 0,
    discounts: 0,
    customer_id: null,
    shipping_address: s.recipient,
    shipping_title: s.courier || null,
    line_items: [],
  } as unknown as Order;
}

/** WhatsApp message for the customer: name, order, items, total, tracking number and link. English and Arabic. */
export function trackingMessage(s: Shipment, o?: Order | null) {
  const first = (s.recipient.name ?? "").trim().split(/\s+/)[0] || "there";
  const items = o ? contentsFor(o) : s.contents ?? "";
  const total = Math.round(Number(o?.total ?? s.cod_amount ?? 0)).toLocaleString("en-US");
  const link = trackingUrl(s.courier, s.tracking);
  const cod = s.cod_amount > 0 ? Math.round(s.cod_amount).toLocaleString("en-US") : null;
  const en = [
    `Hi ${first}, your Shop With Sask order ${s.order_name ?? ""} is on its way.`.replace(/\s+\./, "."),
    items && `Items: ${items}`,
    `Total: ${total} EGP`,
    cod ? `To pay on delivery: ${cod} EGP` : "Paid, nothing to pay on delivery",
    `Tracking number: ${s.tracking}`,
    link && `Track your order: ${link}`,
  ].filter(Boolean).join("\n");
  const ar = [
    `أهلاً ${first}، طلبك من Shop With Sask ${s.order_name ?? ""} في الطريق إليكِ.`,
    items && `المنتجات: ${items}`,
    `الإجمالي: ${total} جنيه`,
    cod ? `المطلوب عند الاستلام: ${cod} جنيه` : "مدفوع، لا يوجد مبلغ عند الاستلام",
    `رقم الشحنة: ${s.tracking}`,
    link && `تتبعي طلبك: ${link}`,
  ].filter(Boolean).join("\n");
  return `${en}\n\n${ar}`;
}

/** Deletes the shipment from the app (all devices) and its saved label. Needs a connection. */
export async function deleteShipment(s: Shipment) {
  if (!navigator.onLine) throw new Error("Connect to the internet to delete");
  const { error } = await supabase!.from("shipments").delete().eq("id", s.id);
  if (error) throw error;
  if (s.awb_path) await supabase!.storage.from("awb").remove([s.awb_path]).catch(() => {});
  await db.transaction("rw", db.shipments, db.outbox, async () => {
    await db.shipments.delete(s.id);
    const queued = await db.outbox.where("table").equals("shipments").toArray();
    await db.outbox.bulkDelete(queued.filter((o) => o.row.id === s.id).map((o) => o.seq!));
  });
}
