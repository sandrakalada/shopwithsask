"use client";

import { db, type Order, type Shipment } from "./db";
import { productMatcher } from "./lines";
import { shopify } from "./sync";
import { supabase } from "./supabase";
import { uploadAwb } from "./awb";
import { newShipmentForOrder, saveShipment, sendToShopify } from "./shipments";

export const pdfFile = (b64: string, name: string) => {
  const bin = atob(b64);
  const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new File([a], name, { type: "application/pdf" });
};

/** What is in the parcel, for the courier: "Title, Size x1 + ..." */
export const parcelDescription = (o: Order | null | undefined, contents: string | null) =>
  (o ? o.line_items.map((l) => `${l.title}${l.variant_title && l.variant_title !== "Default Title" ? `, ${l.variant_title}` : ""} x${l.quantity}`).join(" + ") : contents ?? "").slice(0, 250);

export const BOSTA = "Bosta";

type BostaCreated =
  | { needArea: true; cityId: string | null; cityName: string | null }
  | { needArea?: false; tracking: string; deliveryId: string; area: { city: string; district: string | null }; pdf: string | null; pdfError: string | null; pickup: { date: string } | null; pickupError: string | null };

export type BostaLocation = { id: string; name: string; area: string; isDefault: boolean };
export const bostaLocations = () => shopify("bosta-locations") as unknown as Promise<BostaLocation[]>;
export const bostaCities = () => shopify("bosta-cities") as unknown as Promise<{ id: string; name: string }[]>;

/** Area reader (reads the whole delivery address; only areas Bosta delivers to). */
async function areaCall<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase!.functions.invoke("bosta-edit", { body });
  if (error) throw new Error(error.message);
  if (data?.error) throw new Error(data.error);
  return data as T;
}
export const bostaDistricts = (cityId: string) => areaCall<{ id: string; name: string }[]>({ action: "districts", cityId });
export type BostaGuess = { cityId: string | null; cityName: string | null; districtId: string | null; districtName: string | null };
export const guessAddress = (r: Shipment["recipient"]) =>
  areaCall<BostaGuess>({ action: "area", text: [r.address1, r.address2, r.city].filter(Boolean).join(", "), province: r.province ?? "" });
export const bostaGuess = (s: Shipment) => guessAddress(s.recipient);

/** Creates the Bosta delivery (area from the address, or the one chosen), saves the label and puts the tracking on Shopify.
 * Returns null when the area could not be read from the address. */
export async function createBostaShipment(base: Shipment, order: Order | null | undefined, o: { cityId?: string; districtId?: string; description?: string; locationId?: string } = {}, onStep?: (s: string) => void) {
  const r = base.recipient;
  const address = [r.address1, r.address2, r.city].filter(Boolean).join(", ");
  if (!r.name?.trim() || !r.phone?.trim() || !address || !base.order_name) throw new Error("Name, phone and address are needed");
  onStep?.("Creating in Bosta");
  const qty = order ? order.line_items.reduce((t, l) => t + l.quantity, 0) : base.pieces;
  // product photos: Bosta asks for them because customers may open the parcel
  const match = productMatcher(await db.products.toArray());
  const images = (order?.line_items ?? []).map((l) => l.image || match(l.title).product?.image_url || null).filter((u): u is string => !!u);
  // Bosta refuses areas it does not deliver to ("Uncovered drop off"): let her choose the area on the shipment page
  // read the address ourselves (covered areas only); nothing sure enough -> she picks the area
  if (!o.districtId) {
    const g = await guessAddress(r).catch(() => null);
    if (!g?.districtId || !g.cityId) return null;
    o = { ...o, cityId: g.cityId, districtId: g.districtId };
  }
  const call = shopify("bosta-create", {
    shipment: {
      images,
      locationId: o.locationId,
      orderName: base.order_name, name: r.name, phone: r.phone, address, province: r.province ?? "", cod: base.cod_amount,
      description: o.description ?? parcelDescription(order, base.contents), quantity: qty || 1, comment: base.note ?? "", cityId: o.cityId, districtId: o.districtId,
    },
  }).catch((e: Error) => { if (/uncovered/i.test(e.message) && !o.districtId) return { needArea: true }; throw e; });
  const c = (await call) as unknown as BostaCreated;
  if (c.needArea) return null;
  let row: Shipment = { ...base, courier: BOSTA, tracking: c.tracking };
  if (c.pdf) {
    onStep?.("Saving the label");
    row = { ...row, awb_path: await uploadAwb(row.id, pdfFile(c.pdf, `bosta-${c.tracking}.pdf`)) };
  }
  const saved = await saveShipment(row);
  onStep?.("Updating Shopify");
  const notes = [c.pickupError && `Pickup not booked: ${c.pickupError}`, c.pdfError && `Label not ready yet: ${c.pdfError}`];
  try { await sendToShopify(saved, false); } catch (e) { notes.push(`Shopify not updated: ${(e as Error).message}`); }
  return { saved, area: c.area, pickupDate: c.pickup?.date ?? null, note: notes.filter(Boolean).join(" ") || null };
}

/** One tap from a list. Returns null when the area must be chosen on the shipment page. */
export async function autoBostaShipment(order: Order, onStep?: (s: string) => void, locationId?: string) {
  return createBostaShipment(newShipmentForOrder(order), order, { locationId }, onStep);
}
