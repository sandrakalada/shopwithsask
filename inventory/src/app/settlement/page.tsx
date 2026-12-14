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
import { bostaPaidTotal, isBosta, BOSTA_TRANSFER_FEE, BOSTA_PAYMENTS, bostaBundleOrders, FIRST_PAYDAY, lastPayday, nextPayday, settle } from "@/lib/settlement";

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
const egp2 = (n: number) => `${n < 0 ? "-" : ""}EGP ${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const money = (n: number) => `${n < 0 ? "-" : ""}${egp(Math.abs(n))}`;

const GROUPS: { key: string; title: string; note: string; test: (r: Row) => boolean }[] = [
  { key: "transfer", title: "In the next transfer", note: "Delivered, cash collected. Bosta's own figures.", test: (r) => r.stage === "transfer" || (r.stage === "returned" && !r.deducted) },
  { key: "on_way", title: "On the way", note: "Bosta COD minus Bosta fees, if delivered.", test: (r) => r.stage === "on_way" },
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
    // Bosta's numbers only: shipping taken from the bundle is known once Bosta settles the order (bundle_discount)
    return (ships ?? [])
      .filter((s) => isBosta(s) && !!s.tracking && s.status !== "cancelled")
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((s) => {
        const r = settle(s);
        const fee = r.fee, net = r.net, prepaid = r.exact ? r.bundle : 0;
        const changed = new Date(s.updated_at).getTime();
        const del = deliveredAt(s);
        return { ...s, ...r, fee, net, prepaid, deducted: r.stage === "returned" && changed < lm, overdue: r.stage === "transfer" && !r.exact && !!del && Date.now() - new Date(del).getTime() > 3 * 864e5 };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [ships]);

  const next = nextPayday();
  const isToday = next.toDateString() === new Date().toDateString();
  const sum = (f: (r: Row) => boolean, k: "net" | "cod" | "fee") => rows.filter(f).reduce((t, r) => t + r[k], 0);
  // each Wednesday pays everything Bosta deposited before that day
  const transferRaw = rows.filter((r) => r.stage === "transfer" && r.payDate && new Date(r.payDate).toDateString() === next.toDateString()).reduce((t, r) => t + r.net, 0);
  const notDeposited = rows.filter((r) => r.stage === "transfer" && !r.exact);
  const laterDeposited = rows.filter((r) => r.stage === "transfer" && r.payDate && new Date(r.payDate).toDateString() !== next.toDateString());
  // Bosta takes 25 EGP for each weekly transfer
  const transfer = transferRaw !== 0 ? transferRaw - BOSTA_TRANSFER_FEE : 0;
  const onWay = sum(GROUPS[1].test, "net");
  // still with a shipping company: on the way, or delivered and waiting for the Wednesday transfer
  // deposited in the Bosta wallet and not paid out yet (delivered AND returned: a returned order adds the FlexShip 85 or takes its fees)
  const inWallet = (r: Row) => r.exact && !!r.payDate && new Date(r.payDate).getTime() > Date.now() - 864e5 && r.stage !== "settled";
  const holding = rows.filter((r) => r.stage === "on_way" || r.stage === "transfer" || inWallet(r));
  const withCompany = holding.reduce((t, r) => t + r.net, 0);
  const withCompanyCod = holding.reduce((t, r) => t + r.cod, 0);
  const couriers = [...new Set(rows.map((r) => courierName(r.courier)))].sort();

  const start = new Date(new Date().getFullYear(), new Date().getMonth() + month, 1);
  const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  const inMonth = (r: Row) => { const d = new Date(r.created_at); return d >= start && d < end; };
  const mRows = rows.filter(inMonth);
  const mFees = mRows.reduce((t, r) => t + r.fee, 0);
  const mBundle = mRows.reduce((t, r) => t + r.prepaid, 0);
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
          <p className="text-sm text-taupe">Bosta fees taken off, from {holding.length} order{holding.length === 1 ? "" : "s"} still with the shipping company ({egp(withCompanyCod)} cash to collect).</p>
          {(() => {
            // upcoming Bosta transfers, one row per Wednesday (25 EGP taken from each)
            const byDay = new Map<string, Row[]>();
            for (const r of rows) if (inWallet(r)) {
              const k = new Date(r.payDate!).toDateString();
              byDay.set(k, [...(byDay.get(k) ?? []), r]);
            }
            const days = [...byDay.entries()].sort((x, y) => new Date(x[0]).getTime() - new Date(y[0]).getTime());
            const Line = ({ label, sub, value, tone = "" }: { label: string; sub: string; value: number; tone?: string }) => (
              <div className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0"><p className="text-sm font-semibold">{label}</p><p className="text-xs text-taupe">{sub}</p></div>
                <p className={`shrink-0 text-sm font-semibold ${tone}`}>{money(value)}</p>
              </div>
            );
            const n = (k: number) => `${k} order${k === 1 ? "" : "s"}`;
            return (
              <div className="mt-4 divide-y divide-line border-t border-line">
                {days.map(([k, list], i) => {
                  const d = new Date(k);
                  const first = d.getTime() === FIRST_PAYDAY.getTime();
                  const total = list.reduce((t, r) => t + r.net, 0) - BOSTA_TRANSFER_FEE;
                  // Bosta adds a day's deposits to the wallet balance after midnight (Cairo)
                  const todayStr = new Date().toDateString();
                  const now = list.filter((r) => new Date(r.depositedAt!).toDateString() !== todayStr).reduce((t, r) => t + r.net, 0);
                  const tonight = list.reduce((t, r) => t + r.net, 0) - now;
                  const r2 = (x: number) => Math.round(x * 100) / 100;
                  const label = `${first ? "First transfer" : i === 0 ? "Next transfer" : "Following transfer"} · ${d.toDateString() === new Date().toDateString() ? "today" : day(d)}`;
                  if (i > 0) return <Line key={k} label={label} sub={[`${n(list.length)} deposited by Bosta`, `minus ${BOSTA_TRANSFER_FEE} transfer fee`].join(" · ")} value={total} />;
                  // the same figure as "Total Balance" in the Bosta wallet, to the piaster
                  return (
                    <div key={k} className="py-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-sm font-semibold">{label}</p>
                        <p className="shrink-0 text-sm font-semibold text-success">{money(total)}</p>
                      </div>
                      <div className="mt-1.5 space-y-1 rounded-lg bg-sand/60 p-2.5 text-xs text-taupe">
                        <div className="flex justify-between gap-3"><span>Bosta wallet &quot;Total Balance&quot; now</span><span className="font-semibold text-ink tabular-nums">{egp2(r2(now))}</span></div>
                        {tonight !== 0 && <div className="flex justify-between gap-3"><span>+ deposited today, Bosta adds it to the balance tonight</span><span className="tabular-nums">{egp2(r2(tonight))}</span></div>}
                        <div className="flex justify-between gap-3"><span>- Bosta transfer fee</span><span className="tabular-nums">{egp2(BOSTA_TRANSFER_FEE)}</span></div>
                        <div className="flex justify-between gap-3 border-t border-line pt-1"><span>{n(list.length)}{first ? " · no transfer before this one" : ""}</span><span className="font-semibold tabular-nums">{egp2(r2(total))}</span></div>
                      </div>
                    </div>
                  );
                })}
                {notDeposited.length > 0 && <Line label="Delivered, not deposited yet" sub={`${n(notDeposited.length)} · Bosta COD minus Bosta fees · goes into the transfer after Bosta deposits it`} value={notDeposited.reduce((t, r) => t + r.net, 0)} />}
                {sum((r) => r.overdue, "net") !== 0 && <Line label="Late: delivered over 3 days ago" sub="Bosta has not deposited it yet" value={sum((r) => r.overdue, "net")} tone="text-danger" />}
                <Line label="On the way" sub={`${n(rows.filter((r) => r.stage === "on_way").length)} · Bosta COD minus Bosta fees, if all are delivered`} value={onWay} />
                <p className="pt-2.5 text-[11px] text-faint">All amounts are Bosta&apos;s own figures, re-read from Bosta every 15 minutes and fully re-checked every 3 hours, so any change in Bosta shows here. Bosta transfers every Wednesday all the cash it deposited before that day, minus {BOSTA_TRANSFER_FEE} EGP per transfer.</p>
              </div>
            );
          })()}
        </section>

        {rows.length > 0 && (() => {
          const paid = bostaPaidTotal(), total = bostaBundleOrders();
          // Bosta takes one order from the bundle as soon as the shipment is created (matches the Bosta app)
          const startB = BOSTA_PAYMENTS[0]?.date ?? "2000-01-01";
          const used = rows.filter((r) => r.created_at.slice(0, 10) >= startB).length;
          const left = total - used;
          return (
            <section className="card p-4">
              <p className="text-xs uppercase tracking-wide text-taupe">Bosta shipping bundle</p>
              <p className="mt-1 text-xs text-taupe">{BOSTA_PAYMENTS.length} bundle{BOSTA_PAYMENTS.length === 1 ? "" : "s"} bought ({egp(paid)}): {BOSTA_PAYMENTS.map((p) => `${new Date(p.date).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${p.orders} orders`).join(" · ")}.</p>
              <div className="mt-2 grid grid-cols-3 gap-3 text-sm">
                <div><p className="text-xs text-taupe">Orders bought</p><p className="font-semibold">{total}</p></div>
                <div><p className="text-xs text-taupe">Used</p><p className="font-semibold">{used}</p><p className="text-[11px] text-faint">shipments created</p></div>
                <div><p className="text-xs text-taupe">Remaining</p><p className={`font-semibold ${left <= 0 ? "text-danger" : "text-success"}`}>{left}</p></div>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-sand"><div className={`h-full ${left <= 0 ? "bg-danger" : "bg-success"}`} style={{ width: `${Math.min(100, (used / total) * 100)}%` }} /></div>
              {left <= 3 && <p className="mt-2 text-xs text-danger">{left <= 0 ? "Bundle used up: new shipments are charged from the cash. Buy a new bundle." : `Only ${left} left: buy a new bundle soon.`}</p>}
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
                {list.map((r, i) => (
                  <li key={r.id}>
                    <Link href={`/shipment?id=${r.id}`} className="row">
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1.5 text-sm font-semibold"><span className="shrink-0 rounded-md bg-sand px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-taupe">{i + 1}/{list.length}</span>{settlementProblem(r) && <span className={FLAG} title={settlementProblem(r)!}>!</span>}{r.order_name ?? r.tracking} · {r.recipient.name ?? "Customer"}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-taupe">
                          <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_TONE[r.status]}`}>{courierLabel(r.nok_status, r.nok_location) ?? "Status not read yet"}</span>
                          <span>{r.size ? `${r.size} · ` : ""}COD {egp(r.cod)} · Bosta fees {egp(r.fee)}{r.prepaid > 0 ? ` · shipping ${egp(r.prepaid)} from bundle` : ""}{r.exact ? " · deposited by Bosta" : " · not deposited yet"}</span>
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
            <div><p className="text-xs text-taupe">Bosta fees from cash</p><p className="font-semibold">{egp(Math.round(mFees * 100) / 100)}</p><p className="text-[11px] text-taupe">+ {egp(Math.round(mBundle))} shipping from bundle</p></div>
            <div><p className="text-xs text-taupe">Paid to you</p><p className="font-semibold">{money(mPaid)}</p>{Date.now() < FIRST_PAYDAY.getTime() && <p className="text-[11px] text-taupe">no transfer yet · first on 16 Dec</p>}</div>
            <div><p className="text-xs text-taupe">Success rate</p><p className="font-semibold">{rate === null ? "–" : `${rate}%`}</p></div>
          </div>
        </section>

        {(() => {
          const sel = rows.filter((r) => { const d = isoDay(r.created_at); return d >= from && d <= to; });
          function download() {
            const head = ["Order", "Tracking", "Courier", "Customer", "Phone", "City", "Address", "Zone", "Created", "Picked up", "Delivered", "Returned", "Courier status", "Attempts", "Settlement", "Cash to collect (EGP)", "Parcel size", "Bosta fees from cash incl. VAT (EGP)", "Shipping paid by bundle (EGP)", "Net to you (EGP)", "Deposited by Bosta", "Paid out on", "Figures"];
            const lines = sel.slice().reverse().map((r) => [
              r.order_name ?? "", r.tracking, r.courier, r.recipient.name ?? "", r.recipient.phone ?? "", r.recipient.province || r.recipient.city || "",
              [r.recipient.address1, r.recipient.address2, r.recipient.city].filter(Boolean).join(", "), r.zoneLabel,
              isoDay(r.created_at), isoDay(pickedAt(r)), isoDay(deliveredAt(r)), isoDay(returnedAt(r)), courierLabel(r.nok_status, r.nok_location) ?? r.nok_status ?? "",
              String(r.attempts ?? 0), STAGE[r.stage] ?? r.stage, String(r.cod), r.size ?? "", String(Math.round(r.fee * 100) / 100), String(Math.round(r.prepaid * 100) / 100), String(Math.round(r.net * 100) / 100),
              isoDay(r.depositedAt), isoDay(r.payDate), r.exact ? "Bosta (deposited)" : "Bosta (not deposited yet)",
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
                          {[courierLabel(r.nok_status, r.nok_location) ?? "Not checked yet", r.zoneLabel, r.stage === "returned" ? `return ${egp(r.shipping)} from bundle` : `COD ${egp(r.cod)} · fees ${egp(r.fee)}`, r.payDate ? `paid out ${short(r.payDate)}` : "", r.overdue ? "overdue" : ""].filter(Boolean).join(" · ")}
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
