"use client";

import { useEffect, useState } from "react";
import type { Order, Shipment } from "@/lib/db";
import { bostaCities, bostaDistricts, bostaGuess, bostaLocations, createBostaShipment, type BostaLocation } from "@/lib/bosta";
import { parcelDescription } from "@/lib/bosta";
import { egp } from "@/lib/pdf";
import { TruckIcon } from "./Icons";

/** One tap: creates the delivery in Bosta, books today's pickup, saves the shipping label, puts the tracking on Shopify. */
export default function BostaPanel({ s, order, onDone, loc: initialLoc }: { s: Shipment; order: Order | null | undefined; onDone: (saved: Shipment, note?: string) => Promise<void>; loc?: string | null }) {
  const [locs, setLocs] = useState<BostaLocation[] | null>(null);
  const [loc, setLoc] = useState(initialLoc ?? "");
  const [cities, setCities] = useState<{ id: string; name: string }[] | null>(null);
  const [city, setCity] = useState("");
  const [districts, setDistricts] = useState<{ id: string; name: string }[] | null>(null);
  const [district, setDistrict] = useState("");
  const [desc, setDesc] = useState(() => parcelDescription(order, s.contents));
  const [step, setStep] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let off = false;
    Promise.all([bostaCities(), bostaGuess(s).catch(() => ({ cityId: null, districtId: null }))])
      .then(([c, g]) => {
        if (off) return;
        setCities(c);
        const cid = g.cityId ?? c.find((x) => x.name === "Cairo")?.id ?? "";
        setCity(cid);
        if (g.districtId) setDistrict(g.districtId);
      })
      .catch((e) => !off && setErr(`Could not load Bosta areas: ${(e as Error).message}`));
    return () => { off = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    bostaLocations().then(setLocs).catch(() => setLocs([]));
  }, []);

  useEffect(() => {
    if (!city) return;
    let off = false;
    setDistricts(null);
    bostaDistricts(city)
      .then((d) => { if (!off) { setDistricts(d); setDistrict((cur) => (d.some((x) => x.id === cur) ? cur : "")); } })
      .catch((e) => !off && setErr(`Could not load Bosta areas: ${(e as Error).message}`));
    return () => { off = true; };
  }, [city]);

  const r = s.recipient;
  const ready = !!loc && !!district && !!r.name?.trim() && !!r.phone?.trim() && !!(r.address1 || r.address2) && !!s.order_name;

  async function go() {
    if (!ready) return;
    setErr(null);
    try {
      const res = await createBostaShipment(s, order, { cityId: city, districtId: district, description: desc, locationId: loc }, setStep);
      if (res) await onDone(res.saved, res.note ?? undefined);
    } catch (e) {
      setErr((e as Error).message);
    }
    setStep(null);
  }

  return (
    <section className="card space-y-3 p-4">
      <p className="section-title px-0">Bosta</p>
      <label className="block text-[13px] text-taupe">Pick up from
        <select className="field mt-1 text-ink" value={loc} onChange={(e) => setLoc(e.target.value)} disabled={!locs}>
          <option value="">{locs ? "Choose the pickup location" : "Loading"}</option>
          {locs?.map((l) => <option key={l.id} value={l.id}>{l.name}{l.area ? ` (${l.area})` : ""}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-[13px] text-taupe">City
          <select className="field mt-1 text-ink" value={city} onChange={(e) => setCity(e.target.value)} disabled={!cities}>
            {!cities && <option value="">Loading</option>}
            {cities?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="block text-[13px] text-taupe">Area
          <select className="field mt-1 text-ink" value={district} onChange={(e) => setDistrict(e.target.value)} disabled={!districts}>
            <option value="">{districts ? "Choose area" : "Loading"}</option>
            {districts?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
      </div>
      <label className="block text-[13px] text-taupe">Description on the label
        <input className="field mt-1 text-ink" value={desc} onChange={(e) => setDesc(e.target.value)} />
      </label>
      <p className="text-sm text-taupe">
        Cash to collect <span className="font-semibold text-ink">{egp(s.cod_amount)}</span> · REF {s.order_name?.replace(/\D/g, "")} · customer can open the parcel
      </p>
      {err && <p className="text-sm text-red-700">{err}</p>}
      <button className="btn-dark w-full" disabled={!ready || !!step} onClick={go}>
        <TruckIcon className="h-5 w-5" /> {step ?? "Create in Bosta and get the label"}
      </button>
      {!district && districts && <p className="text-xs text-taupe">Choose the area to continue.</p>}
      <p className="text-xs text-taupe">Goes into today&apos;s Bosta pickup (booked once a day). The shipping label is saved and the tracking goes on the Shopify order.</p>
    </section>
  );
}
