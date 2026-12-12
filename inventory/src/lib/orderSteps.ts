import type { Order, Shipment } from "./db";
import { isDelivered, isFailedAttempt, isOutForDelivery, isReturned } from "./courierStatus";

export type StepState = "done" | "now" | "todo" | "bad" | "skip";
export type Step = { key: string; label: string; state: StepState; note?: string; at?: string | null };

const has = (o: Order, re: RegExp) => (o.tags ?? []).some((t) => re.test(t));

/** The order's journey, from placed to paid, worked out from Shopify tags, the Bosta shipment and the payment. */
export function orderSteps(o: Order, sh?: Shipment | null): Step[] {
  const n = (sh?.nok_status ?? "").toLowerCase();
  const cancelled = !!o.cancelled_at;
  const sent = has(o, /^wa-(sent|delivered|read)$/i) || has(o, /confirm|verified|change|cancel/i);
  const confirmed = has(o, /cod-confirmed|confirmed|akeed: verified/i);
  const change = has(o, /change-requested/i);
  const refused = has(o, /customer-cancel|wa-cancel|rejected/i);
  const shipped = !!sh || o.fulfillment_status === "FULFILLED";
  const moving = /transit|hub|out for|deliver|settled|cashier|operation|return/.test(n) || sh?.status === "picked_up" || sh?.status === "delivered";
  const failed = isFailedAttempt(n);
  const delivered = isDelivered(n) || (!n && sh?.status === "delivered");
  const outFor = isOutForDelivery(n) || failed || delivered;
  const returned = isReturned(n) || sh?.status === "returned";
  const paid = o.financial_status === "PAID" || /settled/.test(n);

  const fulfilled = o.fulfillment_status === "FULFILLED";
  const courier = sh?.courier ? sh.courier.replace(/\s*courier\s*/i, "").trim().toUpperCase() : "";
  // fulfilled with no shipment from the app: delivered by hand
  const personal = !sh && fulfilled;

  const steps: Step[] = [
    { key: "placed", label: "Order placed", state: "done", at: o.created_at },
    { key: "sent", label: has(o, /^(wa-read|order-confirmed|cod-confirmed|instapay-pending|change-requested|cancel-requested)$/i) ? "Confirmation read on WhatsApp" : has(o, /^wa-delivered$/i) ? "Confirmation delivered on WhatsApp" : has(o, /^wa-failed$/i) ? "WhatsApp message failed" : "Confirmation sent on WhatsApp", state: sent ? "done" : has(o, /^wa-failed$/i) ? "bad" : "todo" },
    {
      key: "confirmed",
      label: refused ? "Customer cancelled" : change && !confirmed ? "Customer asked for a change" : "Customer confirmed",
      state: refused ? "bad" : confirmed ? "done" : change ? "now" : sent ? "now" : "todo",
      note: change ? "Change requested" : has(o, /^order-confirmed$/i) && !has(o, /^(cod-confirmed|instapay-pending)$/i) ? "Payment method not chosen yet" : undefined,
    },
  ];
  if (sh) {
    steps.push(
      { key: "shipment", label: `Shipment created${courier ? ` (${courier})` : ""}`, state: "done", note: sh.tracking ? `AWB ${sh.tracking}` : undefined, at: sh.created_at },
      { key: "transit", label: "In transit", state: moving ? "done" : "now" },
      { key: "out", label: "Out for delivery", state: outFor ? "done" : moving ? "now" : "todo" },
      ...(failed && !delivered && !returned ? [{ key: "attempt", label: "Delivery attempt unsuccessful", state: "bad" as StepState, note: sh.nok_status ?? undefined }] : []),
      returned
        ? { key: "delivered", label: sh.nok_status ?? "Returned", state: "bad" }
        : { key: "delivered", label: "Delivered", state: delivered ? "done" : failed ? "now" : outFor ? "now" : "todo", note: failed && !delivered ? "Waiting for another attempt" : undefined },
    );
  } else if (personal) {
    steps.push({ key: "delivered", label: "Delivered personally", state: "done" });
  } else {
    steps.push({ key: "delivered", label: "Delivered", state: "todo" });
  }
  const instaPending = has(o, /instapay-pending/i) && !paid;
  steps.push({ key: "paid", label: /settled/.test(n) ? "Paid to you by the shipping company" : instaPending ? "Pending Instapay" : "Paid", state: paid ? "done" : instaPending ? "now" : delivered || personal ? "now" : "todo", note: instaPending ? "Customer chose Instapay, transfer not received yet" : undefined });
  void shipped;

  if (cancelled) return [steps[0], { key: "cancelled", label: "Order cancelled", state: "bad", at: o.cancelled_at }];
  // steps not needed (paid upfront, or delivered by hand without a WhatsApp confirmation)
  const later = steps.some((x) => ["shipment", "transit", "out", "delivered"].includes(x.key) && x.state === "done") || paid;
  for (const k of ["sent", "confirmed"]) {
    const i = steps.findIndex((x) => x.key === k);
    if (later && steps[i].state !== "done" && steps[i].state !== "bad" && !(k === "confirmed" && change)) steps[i] = { ...steps[i], state: "skip", note: paid && !sh && !personal ? "Paid upfront, not needed" : "Not needed" };
  }
  if (has(o, /edit|amend/i)) steps.splice(3, 0, { key: "edited", label: "Order edited", state: "done", note: (o.tags ?? []).filter((t) => /edit|amend/i.test(t)).join(", ") });
  // only one "now": the first open step
  let seen = false;
  return steps.map((x) => {
    if (x.state !== "now") return x;
    if (seen) return { ...x, state: "todo" as StepState };
    seen = true;
    return x;
  });
}

/** One short status for lists: the furthest step reached (or the problem). */
/** InstaPay brand colours (purple to magenta, white text). */
export const INSTAPAY = "bg-linear-to-r from-[#4A2483] to-[#A3238E] text-white";

export function orderStage(o: Order, sh?: Shipment | null): { text: string; tone: string } | null {
  if (!o.cancelled_at && o.fulfillment_status === "FULFILLED" && o.financial_status === "PAID") return { text: "Completed", tone: "bg-emerald-100 text-emerald-800" };
  const steps = orderSteps(o, sh);
  const bad = steps.find((s) => s.state === "bad");
  // a failed delivery attempt is shown even if the order was marked fulfilled
  if (bad) return { text: bad.label, tone: "bg-red-50 text-red-700" };
  const delivered = steps.find((s) => s.key === "delivered")?.state === "done";
  // furthest step on the way to the customer; "Completed" only once delivered and paid
  const done = steps.filter((s) => s.state === "done" && (s.key !== "paid" || delivered)).pop()!;
  const map: Record<string, [string, string]> = {
    placed: ["New order", "bg-sand text-taupe"],
    sent: [has(o, /^wa-read$/i) ? "Read, waiting for reply" : "Waiting for customer", "bg-amber-50 text-amber-800"],
    confirmed: ["Confirmed", "bg-emerald-50 text-emerald-700"],
    shipment: ["Shipment created", "bg-sky-50 text-sky-800"],
    transit: ["In transit", "bg-sky-50 text-sky-800"],
    out: ["Out for delivery", "bg-sky-50 text-sky-800"],
    delivered: ["Delivered", "bg-emerald-50 text-emerald-700"],
    paid: ["Completed", "bg-emerald-100 text-emerald-800"],
  };
  // customer chose Instapay on WhatsApp and the transfer has not arrived yet
  if (has(o, /instapay-pending/i) && o.financial_status !== "PAID") return { text: "Confirmed Instapay", tone: INSTAPAY };
  const change = steps.find((s) => s.key === "confirmed" && s.state === "now" && s.note);
  if (change && done.key === "sent") return { text: "Change requested", tone: "bg-amber-50 text-amber-800" };
  // "New order" only for the first 3 days after it came in
  if (done.key === "placed") return Date.now() - new Date(o.created_at).getTime() < 3 * 86400_000 ? { text: "New order", tone: "bg-sand text-taupe" } : null;
  // confirmed on WhatsApp with cash on delivery
  if (done.key === "confirmed" && has(o, /^cod-confirmed$/i)) return { text: "Confirmed COD", tone: "bg-emerald-600 text-white" };
  // tapped Confirm Order but has not chosen cash or Instapay yet
  if (done.key === "confirmed" && has(o, /^order-confirmed$/i)) return { text: "Confirmed, payment pending", tone: "bg-emerald-50 text-emerald-700" };
  const [text, tone] = map[done.key];
  return { text, tone };
}
