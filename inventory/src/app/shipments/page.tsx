"use client";

import { useSaved } from "@/lib/useSaved";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type Shipment, type ShipmentStatus } from "@/lib/db";
import { egp } from "@/lib/pdf";
import { Header } from "@/components/ui";
import { STATUS_TONE, refusedReturning, statusText, statusTone } from "@/lib/shipments";
import ShippingProblems from "@/components/ShippingProblems";
import { FLAG, shipmentProblem } from "@/lib/problems";
import { Attempts, ScorePill } from "@/components/CustomerScore";
import { phoneKey, useScoresByPhone } from "@/lib/customerScore";
import { isDelivered, isFailedAttempt, isRefused, isReturned } from "@/lib/courierStatus";

type Filter = "active" | ShipmentStatus | "rescheduled" | "refused" | "all";
const FILTERS: [Filter, string][] = [["active", "Open"], ["ready", "Created"], ["picked_up", "In transit"], ["rescheduled", "Rescheduled"], ["refused", "Refused"], ["delivered", "Delivered"], ["returned", "Returned"], ["all", "All"]];
type Period = "all" | "week" | "month" | "last_month" | "custom";
const PERIODS: [Period, string][] = [["all", "All time"], ["week", "This week"], ["month", "This month"], ["last_month", "Last month"], ["custom", "Pick dates"]];
const isOpen = (s: { status: string }) => s.status === "ready" || s.status === "picked_up";
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** [from, to) in local time, or null for all time */
function range(p: Period, from: string, to: string): [number, number] | null {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (p === "week") { const d = new Date(day); d.setDate(d.getDate() - ((d.getDay() + 1) % 7)); return [d.getTime(), Infinity]; } // week starts Saturday
  if (p === "month") return [new Date(now.getFullYear(), now.getMonth(), 1).getTime(), Infinity];
  if (p === "last_month") return [new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), new Date(now.getFullYear(), now.getMonth(), 1).getTime()];
  if (p === "custom") {
    const a = from ? new Date(from + "T00:00").getTime() : -Infinity;
    const b = to ? new Date(to + "T00:00").getTime() + 864e5 : Infinity;
    return [a, b];
  }
  return null;
}
/** refused / rescheduled moments: saved history, or the live state for older rows */
function events(s: Shipment, kind: "refused" | "rescheduled") {
  const ex = (s.exceptions ?? []).filter((e) => (kind === "refused" ? e.kind === "refused" : e.kind !== "refused"));
  if (ex.length) return ex;
  const live = kind === "refused" ? isRefused(s) : isOpen(s) && isFailedAttempt(s.nok_status) && !isRefused(s);
  return live ? [{ at: s.nok_checked_at ?? s.updated_at ?? s.created_at, reason: s.nok_location ?? "", kind }] : [];
}
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

export default function ShipmentsPage() {
  const router = useRouter();
  const [f, setF] = useSaved<Filter>("tracking-filter", "active");
  const [q, setQ] = useSaved<string>("shipments-q", "", null, "session");
  const [period, setPeriod] = useSaved<Period>("tracking-period", "all");
  const [from, setFrom] = useSaved<string>("tracking-from", ymd(new Date(new Date().getFullYear(), new Date().getMonth(), 1)));
  const [to, setTo] = useSaved<string>("tracking-to", ymd(new Date()));
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const scores = useScoresByPhone();
  const all = useLiveQuery(() => db.shipments.orderBy("created_at").reverse().toArray(), []);

  const r = useMemo(() => range(period, from, to), [period, from, to]);
  const inR = (iso?: string | null) => !r || (!!iso && new Date(iso).getTime() >= r[0] && new Date(iso).getTime() < r[1]);
  const matches = (s: Shipment, k: Filter) => {
    if (k === "rescheduled" && (!isOpen(s) || isDelivered(s.nok_status) || isReturned(s.nok_status) || refusedReturning(s))) return false; // only ones still waiting for delivery
    if (k === "refused" || k === "rescheduled") return events(s, k).some((e) => inR(e.at));
    if (!inR(s.created_at)) return false;
    if (k === "active") return isOpen(s);
    if (k === "picked_up") return s.status === "picked_up" && !refusedReturning(s);
    return k === "all" || s.status === k;
  };
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (all ?? []).filter((s) => {
      if (!matches(s, f)) return false;
      if (!t) return true;
      return [s.tracking, s.order_name, s.recipient.name, s.recipient.phone].some((x) => (x ?? "").toLowerCase().includes(t));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, f, q, r]);
  const counts = useMemo(() => ({
    rescheduled: (all ?? []).filter((s) => matches(s, "rescheduled")).length,
    refused: (all ?? []).filter((s) => matches(s, "refused")).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [all, r]);
  const why = (s: Shipment) => {
    if (f !== "refused" && f !== "rescheduled") return null;
    const e = events(s, f).filter((x) => inR(x.at)).at(-1);
    return e ? `${f === "refused" ? "Refused" : "Not delivered"} ${fmtDay(e.at)}${e.reason ? `: ${e.reason}` : ""}` : null;
  };
  const toCollect = rows.filter((s) => s.status === "ready" || s.status === "picked_up").reduce((t, s) => t + s.cod_amount, 0);

  return (
    <>
      <Header title="Order tracking" />
      <main className="space-y-4 p-4">
        <ShippingProblems />
        {note && (
          <p role="status" className={`card flex items-start justify-between gap-3 p-3 text-sm ${note.ok ? "text-emerald-800" : "text-amber-800"}`}>
            <span>{note.text}</span>
            <button className="btn-plain min-h-9 px-3 text-[13px]" onClick={() => setNote(null)}>OK</button>
          </p>
        )}

        <input className="field" type="search" placeholder="Tracking, order, name or phone" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
          {FILTERS.map(([k, l]) => (
            <button key={k} onClick={() => setF(k)} className={`chip ${f === k ? "chip-on" : ""}`}>{l}{(k === "rescheduled" || k === "refused") && counts[k] > 0 ? ` (${counts[k]})` : ""}</button>
          ))}
        </div>
        <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
          {PERIODS.map(([k, l]) => (
            <button key={k} onClick={() => setPeriod(k)} className={`chip ${period === k ? "chip-on" : ""}`}>{l}</button>
          ))}
        </div>
        {period === "custom" && (
          <div className="flex items-center gap-2">
            <input type="date" className="field" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
            <span className="text-taupe">to</span>
            <input type="date" className="field" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To" />
          </div>
        )}
        <p className="px-1 text-[13px] text-taupe">
          {rows.length} shipments{toCollect > 0 ? ` · ${egp(toCollect)} still to collect` : ""}
        </p>

        {/* desktop table */}
        <div className="card hidden overflow-hidden lg:block">
          <table className="w-full text-sm">
            <thead className="text-left text-[12px] uppercase tracking-wide text-taupe">
              <tr className="border-b border-line">
                <th className="px-4 py-3 font-medium">Tracking</th>
                <th className="px-4 py-3 font-medium">Order</th>
                <th className="px-4 py-3 font-medium">Customer</th>
                <th className="px-4 py-3 font-medium">City</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Attempts</th>
                <th className="px-4 py-3 text-right font-medium">Collect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((s) => (
                <tr key={s.id} className="cursor-pointer hover:bg-sand/60" onClick={() => router.push(`/shipment?id=${s.id}`)}>
                  <td className="px-4 py-3 font-semibold" dir="ltr">{s.tracking}</td>
                  <td className="px-4 py-3">{s.order_name ?? "Manual"}</td>
                  <td className="px-4 py-3"><span className="flex items-center gap-1.5"><span className="truncate">{s.recipient.name}</span><ScorePill sc={scores?.get(phoneKey(s.recipient.phone))} /></span></td>
                  <td className="px-4 py-3">{s.recipient.city}</td>
                  <td className="px-4 py-3"><span className="inline-flex items-center gap-1.5"><span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${statusTone(s)}`}>{statusText(s)}</span>{shipmentProblem(s) && <span className={FLAG} title={shipmentProblem(s)!}>!</span>}</span></td>
                  <td className="px-4 py-3"><Attempts s={s} />{why(s) && <p className="mt-0.5 text-[12px] text-amber-800">{why(s)}</p>}</td>
                  <td className="px-4 py-3 text-right">{s.cod_amount > 0 ? egp(s.cod_amount) : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p className="p-4 text-sm text-taupe">No shipments here.</p>}
        </div>

        {/* phone list */}
        <ul className="card divide-y divide-line overflow-hidden lg:hidden">
          {rows.map((s) => (
            <li key={s.id}>
              <Link href={`/shipment?id=${s.id}`} className="row">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-[15px] font-semibold"><span className="truncate">{s.recipient.name ?? "Customer"}{s.order_name ? ` · ${s.order_name}` : ""}</span><ScorePill sc={scores?.get(phoneKey(s.recipient.phone))} /></p>
                  <p className="truncate text-xs text-taupe"><span dir="ltr">{s.tracking}</span>{s.recipient.city ? ` · ${s.recipient.city}` : ""}{/bosta/i.test(s.courier) ? <> · Attempts <Attempts s={s} /></> : null}</p>
                  {/* status on its own line, so a long Bosta status never squeezes the name */}
                  <p className="mt-1.5 flex items-start gap-1.5">
                    {shipmentProblem(s) && <span className={`mt-0.5 shrink-0 ${FLAG}`} title={shipmentProblem(s)!}>!</span>}
                    <span className={`rounded-lg px-2 py-0.5 text-xs font-semibold leading-snug ${statusTone(s)}`}>{(() => { const t = statusText(s); const [head, ...rest] = t.split(" · "); return rest.length && why(s)?.includes(rest.join(" · ")) ? head : t; })()}</span>
                  </p>
                  {why(s) && <p className="mt-1 text-xs font-semibold text-amber-800">{why(s)}</p>}
                  {shipmentProblem(s) && <p className="truncate text-xs font-semibold text-danger">{shipmentProblem(s)}</p>}
                </div>
                {s.cod_amount > 0 && <p className="shrink-0 self-start text-sm font-semibold">{egp(s.cod_amount)}</p>}
              </Link>
            </li>
          ))}
          {!rows.length && <li className="p-4 text-sm text-taupe">No shipments here.</li>}
        </ul>
      </main>
    </>
  );
}
