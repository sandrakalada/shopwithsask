"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Order } from "@/lib/db";
import { COURIERS, type Courier } from "@/lib/couriers";
import { bostaLocations, type BostaLocation } from "@/lib/bosta";
import { TruckIcon } from "./Icons";

/** "Create shipment": first asks which shipping company to use, then books it in one tap.
 * If the company needs more details (e.g. the area cannot be read from the address), opens the shipment page. */
export default function CreateShipmentButton({ order, className = "btn-light min-h-10 px-3 text-[14px]", onDone }: { order: Order; className?: string; onDone?: (msg: { ok: boolean; text: string }) => void }) {
  const router = useRouter();
  const [step, setStep] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);

  function open(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (step) return;
    setErr(null);
    setChoosing(true);
  }

  async function ship(c: Courier, loc: string) {
    setChoosing(false);
    try {
      const r = await c.create(order, setStep, loc);
      if (!r) {
        router.push(`/shipment?order=${order.id}&courier=${c.id}&loc=${encodeURIComponent(loc)}`);
        return;
      }
      onDone?.(r);
    } catch (x) {
      setErr(`${c.name}: ${(x as Error).message}`);
    }
    setStep(null);
  }

  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      <button className={className} onClick={open} disabled={!!step} aria-busy={!!step} aria-haspopup="dialog">
        {step ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden /> : <TruckIcon className="h-4 w-4" />}
        {step ?? "Create shipment"}
      </button>
      {err && <span className="max-w-[14rem] text-right text-xs text-red-700">{err}</span>}
      {choosing && <CourierChooser order={order} onPick={ship} onClose={() => setChoosing(false)} />}
    </span>
  );
}

function CourierChooser({ order, onPick, onClose }: { order: Order; onPick: (c: Courier, loc: string) => void; onClose: () => void }) {
  // step 1: the company, step 2: where the parcel is picked up from (asked every time)
  const [courier, setCourier] = useState<Courier | null>(COURIERS.length === 1 ? COURIERS[0] : null);
  const [locs, setLocs] = useState<BostaLocation[] | null>(null);
  const [locErr, setLocErr] = useState<string | null>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  useEffect(() => {
    if (!courier) return;
    let off = false;
    bostaLocations().then((l) => !off && setLocs(l)).catch((e) => !off && setLocErr((e as Error).message));
    return () => { off = true; };
  }, [courier]);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end bg-black/40 lg:items-center lg:justify-center" onClick={(e) => { stop(e); onClose(); }} role="dialog" aria-modal="true" aria-label="Choose the shipping company">
      <div className="pb-safe mx-auto w-full max-w-xl rounded-t-[22px] bg-canvas lg:max-w-md lg:rounded-[22px] lg:shadow-2xl" onClick={stop}>
        <div className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-line lg:hidden" />
        <div className="flex items-center gap-3 px-5 pt-4">
          <div className="min-w-0 flex-1">
            <p className="text-[17px] font-semibold">Ship {order.name} with</p>
            <p className="text-[13px] text-taupe">{courier ? `${courier.name}: where is it picked up from?` : "Choose the shipping company"}</p>
          </div>
          <button onClick={onClose} className="-m-1.5 flex h-11 w-11 items-center justify-center rounded-full bg-sand bg-clip-content p-1.5 text-taupe" aria-label="Close">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        {courier ? (
          <ul className="space-y-2 px-5 pt-4 pb-5">
            <li className="text-xs font-semibold tracking-wide text-taupe uppercase">Pick up from</li>
            {!locs && !locErr && <li className="card p-4 text-sm text-taupe">Loading your pickup locations</li>}
            {locErr && <li className="card p-4 text-sm text-red-700">Could not load pickup locations: {locErr}</li>}
            {locs?.map((l) => (
              <li key={l.id}>
                <button onClick={() => onPick(courier, l.id)} className="card flex w-full items-center gap-3 p-4 text-left active:bg-sand">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-sand"><TruckIcon className="h-5 w-5 text-taupe" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[16px] font-semibold" dir="auto">{l.name}</span>
                    <span className="block text-[13px] text-taupe">{l.area}{l.isDefault ? " · default" : ""}</span>
                  </span>
                  <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-faint" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden><path d="m9 6 6 6-6 6" /></svg>
                </button>
              </li>
            ))}
            {COURIERS.length > 1 && <li><button className="text-sm font-semibold text-caramel" onClick={() => { setCourier(null); setLocs(null); }}>Back</button></li>}
          </ul>
        ) : (
        <ul className="space-y-2 px-5 pt-4 pb-5">
          {COURIERS.map((c) => (
            <li key={c.id}>
              <button onClick={() => setCourier(c)} className="card flex w-full items-center gap-3 p-4 text-left active:bg-sand">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-sand text-[13px] font-bold">{c.name.slice(0, 3)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[16px] font-semibold">{c.fullName === c.name ? c.name : `${c.fullName} (${c.name})`}</span>
                  <span className="block text-[13px] text-taupe">{c.note}</span>
                </span>
                <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-faint" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden><path d="m9 6 6 6-6 6" /></svg>
              </button>
            </li>
          ))}
        </ul>
        )}
      </div>
    </div>,
    document.body,
  );
}
