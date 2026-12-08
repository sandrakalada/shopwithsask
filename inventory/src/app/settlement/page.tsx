"use client";

import { courierLabel } from "@/lib/courierStatus";
import { useSaved } from "@/lib/useSaved";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type Shipment } from "@/lib/db";
import { egp } from "@/lib/pdf";
import { Header } from "@/components/ui";
import { FLAG, settlementProblem } from "@/lib/problems";
import { STATUS_TONE } from "@/lib/shipments";
import { BOSTA_BUNDLE, BOSTA_COD_FREE, BOSTA_FLEX_CUT, BOSTA_FLEX_FEE, bostaPaidTotal, BOSTA_OPEN_PACKAGE, BOSTA_ZONES, isBosta, VAT, BOSTA_TRANSFER_FEE, lastPayday, nextPayday, settle } from "@/lib/settlement";

type Row = Shipment & ReturnType<typeof settle> & { deducted: boolean; overdue: boolean; prepaid: number };

/** "Bosta" -> "BOSTA" */
const courierName = (c: string) => c.replace(/\s*courier\s*/i, "").trim().toUpperCase() || "SHIPPING";
const day = (d: Date) => d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });
/** when Bosta picked the parcel up from her, and when it reached the customer (from the courier steps) */
const stepTime = (r: Shipment, re: RegExp) => r.nok_steps?.find((x) => x.done && x.time && re.test(x.label))?.time ?? null;
const pickedAt = (r: Shipment) => stepTime(r, /picked up from business/i) ?? stepTime(r, /^picked up$/i);
const deliveredAt = (r: Shipment) => stepTime(r, /^delivered/i);
const returnedAt = (r: Shipment) => stepTime(r, /returned|return(ed)? to (origin|business)/i);
const short = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null);
const isoDay = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-CA") : "");
const STAGE: Record<string, string> = { transfer: "Delivered, in next transfer", on_way: "On the way", settled: "Paid to you", returned: "Returned", lost: "Lost or damaged" };
function Dates({ r }: { r: Shipment }) {
  const p = short(pickedAt(r)), d = short(deliveredAt(r)), b = short(returnedAt(r));
  return <p className="text-[11px] text-taupe">Picked up {p ?? "not yet"} · {b ? `Returned ${b}` : `Delivered ${d ?? "not yet"}`}</p>;
}
const money = (n: number) => `${n < 0 ? "-" : ""}${egp(Math.abs(n))}`;

const GROUPS: { key: string; title: string; note: string; test: (r: Row) => boolean }[] = [
  { key: "transfer", title: "In the next transfer", note: "Delivered, cash collected. Fees come out of your Bosta balance first; only fees above it are taken from the cash.", test: (r) => r.stage === "transfer" || (r.stage === "returned" && !r.deducted) },
  { key: "on_way", title: "On the way", note: "If delivered, this is what you will get.", test: (r) => r.stage === "on_way" },
  { key: "settled", title: "Paid to you", note: "Settled by the shipping company.", test: (r) => r.stage === "settled" || (r.stage === "returned" && r.deducted) },
  { key: "lost", title: "Lost or damaged", note: "Follow up with the shipping company.", test: (r) => r.stage === "lost" },
];

export default function SettlementPage() {
  const ships = useLiveQuery(() => db.shipments.toArray(), []);
  const [month, setMonth] = useSaved<number>("settlement-month", 0, null, "session");
  const today = new Date().toLocaleDateString("en-CA");
  const [from, setFrom] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1).toLocaleDateString("en-CA"));
  const [to, setTo] = useState(today);

  const rows = useMemo<Row[]>(() => {
    const lm = lastPayday().getTime();
    // fees come out of the prepaid Bosta balance first (oldest shipment first), so the cash comes in full until it runs out
    let balance = bostaPaidTotal();
    return (ships ?? [])
      .filter((s) => isBosta(s) && !!s.tracking && s.status !== "cancelled")
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((s) => {
        const r = settle(s);
        const prepaid = Math.max(0, Math.min(r.fee, balance));
        balance -= prepaid;
        const changed = new Date(s.updated_at).getTime();
        return { ...s, ...r, net: r.net + prepaid, prepaid, deducted: r.stage === "returned" && changed < lm, overdue: r.stage === "transfer" && changed < lm };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [ships]);

  const next = nextPayday();
  const isToday = next.toDateString() === new Date().toDateString();
  const sum = (f: (r: Row) => boolean, k: "net" | "cod" | "fee") => rows.filter(f).reduce((t, r) => t + r[k], 0);
  const transferRaw = sum(GROUPS[0].test, "net");
  // Bosta takes 25 EGP for each weekly transfer
  const transfer = transferRaw !== 0 ? transferRaw - BOSTA_TRANSFER_FEE : 0;
  const onWay = sum(GROUPS[1].test, "net");
  // still with a shipping company: on the way, or delivered and waiting for the Wednesday transfer
  const holding = rows.filter((r) => r.stage === "on_way" || r.stage === "transfer");
  const withCompany = holding.reduce((t, r) => t + r.net, 0);
  const withCompanyCod = holding.reduce((t, r) => t + r.cod, 0);
  const couriers = [...new Set(rows.map((r) => courierName(r.courier)))].sort();

  const start = new Date(new Date().getFullYear(), new Date().getMonth() + month, 1);
  const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  const inMonth = (r: Row) => { const d = new Date(r.created_at); return d >= start && d < end; };
  const mRows = rows.filter(inMonth);
  const mFees = mRows.reduce((t, r) => t + r.fee, 0);
  const mPaid = mRows.filter(GROUPS[2].test).reduce((t, r) => t + r.net, 0);
  const delivered = mRows.filter((r) => r.stage === "transfer" || r.stage === "settled").length;
  const returned = mRows.filter((r) => r.stage === "returned").length;
  const rate = delivered + returned ? Math.round((delivered / (delivered + returned)) * 100) : null;

  return (
    <>
      <Header title="Settlement" />
      <main className="space-y-4 p-4 pb-28 lg:space-y-6">
        <section className="card p-4">
          <p className="text-xs uppercase tracking-wide text-taupe">Expected cash with shipping companies</p>
          <p className="mt-1 text-[32px] font-bold tracking-tight">{money(withCompany)}</p>
          <p className="text-sm text-taupe">Fees above your Bosta balance taken off, from {holding.length} order{holding.length === 1 ? "" : "s"} still with the shipping company ({egp(withCompanyCod)} cash to collect).</p>
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-3 text-sm">
            <div>
              <p className="text-xs text-taupe">Next transfer {isToday ? "today" : day(next)}</p>
              <p className="font-semibold">{money(transfer)}</p>
              <p className="text-xs text-taupe">delivered orders, every Wednesday, after the {BOSTA_TRANSFER_FEE} EGP transfer fee</p>
            </div>
            <div>
              <p className="text-xs text-taupe">On the way</p>
              <p className="font-semibold">{money(onWay)}</p>
              <p className="text-xs text-taupe">if all are delivered</p>
            </div>
            {sum((r) => r.overdue, "net") !== 0 && (
              <div className="col-span-2">
                <p className="text-xs text-taupe">Overdue from last Wednesday</p>
                <p className="font-semibold text-danger">{money(sum((r) => r.overdue, "net"))}</p>
              </div>
            )}
          </div>
        </section>

        {rows.length > 0 && (() => {
          const paid = bostaPaidTotal();
          const used = rows.reduce((t, r) => t + r.fee, 0);
          const left = paid - used;
          return (
            <section className="card p-4">
              <p className="text-xs uppercase tracking-wide text-taupe">Bosta balance</p>
              <p className="mt-1 text-xs text-taupe">Already paid to Bosta. Fees come out of this, so delivered cash is transferred in full while there is balance left.</p>
              <div className="mt-2 grid grid-cols-3 gap-3 text-sm">
                <div><p className="text-xs text-taupe">Paid</p><p className="font-semibold">{egp(paid)}</p></div>
                <div><p className="text-xs text-taupe">Fees used</p><p className="font-semibold">{egp(Math.round(used * 100) / 100)}</p></div>
                <div><p className="text-xs text-taupe">Left</p><p className={`font-semibold ${left < 0 ? "text-danger" : "text-success"}`}>{egp(Math.round(left * 100) / 100)}</p></div>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-sand"><div className={`h-full ${left < 0 ? "bg-danger" : "bg-success"}`} style={{ width: `${Math.min(100, (used / paid) * 100)}%` }} /></div>
            </section>
          );
        })()}

        {couriers.map((c) => {
          const list = holding.filter((r) => courierName(r.courier) === c);
          return (
            <details key={c} open className="card group overflow-hidden">
              <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
                <span>
                  <span className="text-[15px] font-semibold">{c}</span>
                  <span className="block text-xs text-taupe">{list.length} order{list.length === 1 ? "" : "s"} with them · expected {money(list.reduce((t, r) => t + r.net, 0))}</span>
                </span>
                <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-taupe transition-transform group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
              </summary>
              <ul className="divide-y divide-line border-t border-line">
                {list.map((r) => (
                  <li key={r.id}>
                    <Link href={`/shipment?id=${r.id}`} className="row">
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1.5 text-sm font-semibold">{settlementProblem(r) && <span className={FLAG} title={settlementProblem(r)!}>!</span>}{r.order_name ?? r.tracking} · {r.recipient.name ?? "Customer"}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-taupe">
                          <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_TONE[r.status]}`}>{courierLabel(r.nok_status, r.nok_location) ?? "Status not read yet"}</span>
                          <span>{r.zoneLabel} · COD {egp(r.cod)} · fee {egp(r.fee)}{r.prepaid >= r.fee && r.fee > 0 ? " (paid from balance)" : r.prepaid > 0 ? ` (${egp(r.prepaid)} from balance)` : ""}</span>
                        </p>
                        <Dates r={r} />
                        {r.nok_checked_at && <p className="text-[11px] text-faint">checked {new Date(r.nok_checked_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</p>}
                      </div>
                      <span className={`shrink-0 text-sm font-semibold ${r.net < 0 ? "text-danger" : "text-success"}`}>{money(r.net)}</span>
                    </Link>
                  </li>
                ))}
                {!list.length && <li className="px-4 py-3 text-sm text-taupe">No orders with them right now.</li>}
              </ul>
              <details className="group/p border-t border-line px-4 py-2 text-sm">
                <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between [&::-webkit-details-marker]:hidden">
                  <span className="text-xs font-semibold tracking-wide text-taupe uppercase">{(BOSTA_BUNDLE ? `Bosta bundle: ${BOSTA_BUNDLE} EGP per shipment` : `Bosta prices (small & medium, + ${Math.round(VAT * 100)}% VAT)`)}</span>
                  <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-taupe transition-transform group-open/p:rotate-180" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
                </summary>
                  <>
                    <ul className="divide-y divide-line">
                      {Object.values(BOSTA_ZONES).map((z) => (
                        <li key={z.label} className="flex justify-between py-1.5">
                          <span>{z.label}</span>
                          <span className="text-right text-taupe">deliver <span className="font-semibold text-ink">{egp(z.fee)}</span> · not delivered {egp(z.ret)} · return {egp(z.cret)}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 pb-2 text-xs text-taupe">{BOSTA_BUNDLE ? `Starter bundle: 2,000 EGP for 20 shipments, so every shipment costs you ${BOSTA_BUNDLE} EGP in any area, delivered or returned. The list above is Bosta's normal price without the bundle.` : `Delivered: deliver fee + ${BOSTA_OPEN_PACKAGE} EGP open package, plus 1% of the cash above ${BOSTA_COD_FREE.toLocaleString("en-US")} EGP, all + VAT. Refused or not delivered: return to origin fee + VAT. Customer return: return fee + VAT. FlexShip: if the customer opens and refuses, she pays ${BOSTA_FLEX_FEE} EGP and Bosta keeps ${BOSTA_FLEX_CUT}. Fees come out of the balance you already paid Bosta (${bostaPaidTotal().toLocaleString("en-US")} EGP so far).`}</p>
                  </>
              </details>
            </details>
          );
        })}

        <section className="card p-4">
          <div className="flex items-center justify-between">
            <button className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-sand active:bg-sand" aria-label="Previous month" onClick={() => setMonth((m) => m - 1)}><svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m15 18-6-6 6-6" /></svg></button>
            <p className="font-semibold">{start.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</p>
            <button className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-sand active:bg-sand disabled:opacity-30" aria-label="Next month" disabled={month >= 0} onClick={() => setMonth((m) => Math.min(0, m + 1))}><svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m9 6 6 6-6 6" /></svg></button>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 text-sm lg:grid-cols-4">
            <div><p className="text-xs text-taupe">Shipments</p><p className="font-semibold">{mRows.length}</p></div>
            <div><p className="text-xs text-taupe">Shipping fees (incl. VAT)</p><p className="font-semibold">{egp(mFees)}</p></div>
            <div><p className="text-xs text-taupe">Paid to you</p><p className="font-semibold">{money(mPaid)}</p></div>
            <div><p className="text-xs text-taupe">Success rate</p><p className="font-semibold">{rate === null ? "–" : `${rate}%`}</p></div>
          </div>
        </section>

        {(() => {
          const sel = rows.filter((r) => { const d = isoDay(r.created_at); return d >= from && d <= to; });
          function download() {
            const head = ["Order", "Tracking", "Courier", "Customer", "Phone", "City", "Address", "Zone", "Created", "Picked up", "Delivered", "Returned", "Courier status", "Attempts", "Settlement", "Cash to collect (EGP)", "Bosta fee incl. VAT (EGP)", "Paid from balance (EGP)", "Net to you (EGP)"];
            const lines = sel.slice().reverse().map((r) => [
              r.order_name ?? "", r.tracking, r.courier, r.recipient.name ?? "", r.recipient.phone ?? "", r.recipient.province || r.recipient.city || "",
              [r.recipient.address1, r.recipient.address2, r.recipient.city].filter(Boolean).join(", "), r.zoneLabel,
              isoDay(r.created_at), isoDay(pickedAt(r)), isoDay(deliveredAt(r)), isoDay(returnedAt(r)), courierLabel(r.nok_status, r.nok_location) ?? r.nok_status ?? "",
              String(r.attempts ?? 0), STAGE[r.stage] ?? r.stage, String(r.cod), String(Math.round(r.fee * 100) / 100), String(Math.round(r.prepaid * 100) / 100), String(Math.round(r.net * 100) / 100),
            ]);
            const csv = [head, ...lines].map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
            const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
            const a = document.createElement("a");
            a.href = url; a.download = `settlement-${from}-to-${to}.csv`; a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
          return (
            <section className="card p-4">
              <p className="text-xs uppercase tracking-wide text-taupe">Export to CSV</p>
              <p className="mt-1 text-xs text-taupe">Shipments created in these dates, with pickup and delivery dates, cash, fees and status.</p>
              <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
                <label className="block"><span className="text-xs text-taupe">From</span><input type="date" className="field mt-1 w-full" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
                <label className="block"><span className="text-xs text-taupe">To</span><input type="date" className="field mt-1 w-full" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
              </div>
              <div className="mt-2 flex flex-wrap gap-2 text-xs">
                {[["This month", new Date(new Date().getFullYear(), new Date().getMonth(), 1)], ["Last 7 days", new Date(Date.now() - 6 * 86400_000)], ["Last 30 days", new Date(Date.now() - 29 * 86400_000)], ["All", new Date(2020, 0, 1)]].map(([l, d]) => (
                  <button key={l as string} className="chip" onClick={() => { setFrom((d as Date).toLocaleDateString("en-CA")); setTo(today); }}>{l as string}</button>
                ))}
              </div>
              <button className="btn btn-dark mt-3 w-full disabled:opacity-40" disabled={!sel.length} onClick={download}>Download CSV ({sel.length} shipment{sel.length === 1 ? "" : "s"})</button>
            </section>
          );
        })()}

        {GROUPS.filter((g) => g.key === "settled" || g.key === "lost").map((g) => {
          const list = rows.filter(g.test);
          if (!list.length) return null;
          return (
            <section key={g.key}>
              <p className="section-title">{g.title} ({list.length})</p>
              <ul className="card divide-y divide-line overflow-hidden">
                {list.map((r) => (
                  <li key={r.id}>
                    <Link href={`/shipment?id=${r.id}`} className="row">
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1.5 text-sm font-semibold">{settlementProblem(r) && <span className={FLAG} title={settlementProblem(r)!}>!</span>}{r.order_name ?? r.tracking} · {r.recipient.name ?? "Customer"}</p>
                        {settlementProblem(r) && <p className="text-xs font-semibold text-danger">{settlementProblem(r)}</p>}
                        <p className="text-xs text-taupe">
                          {[courierLabel(r.nok_status, r.nok_location) ?? "Not checked yet", r.zoneLabel, r.stage === "returned" ? `return fee ${egp(r.fee)}` : `COD ${egp(r.cod)} · fee ${egp(r.fee)}`, r.overdue ? "overdue" : ""].filter(Boolean).join(" · ")}
                        </p>
                        <Dates r={r} />
                      </div>
                      <span className={`shrink-0 text-sm font-semibold ${r.net < 0 ? "text-danger" : "text-success"}`}>{money(r.net)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="mt-1.5 px-1 text-xs text-taupe">{g.note}</p>
            </section>
          );
        })}
        {ships && !rows.length && <p className="card p-4 text-sm text-taupe">No shipments yet.</p>}

      </main>
    </>
  );
}
