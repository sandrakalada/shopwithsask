"use client";

import { MAX_ATTEMPTS, failedAttempts, useCustomerScore, type Score } from "@/lib/customerScore";
import type { Shipment } from "@/lib/db";

/** "1/3" delivery attempts, red when an attempt failed. */
export function Attempts({ s, className = "" }: { s: Shipment; className?: string }) {
  const n = s.attempts ?? 0;
  const bad = failedAttempts(s) > 0;
  return (
    <span className={`whitespace-nowrap font-semibold ${bad ? "text-danger" : ""} ${className}`} title="Delivery attempts">
      {n}/{MAX_ATTEMPTS}
    </span>
  );
}

export function ScorePill({ sc }: { sc?: Score }) {
  if (!sc) return <span className="shrink-0 whitespace-nowrap rounded-full bg-gray-200 px-2 py-0.5 text-xs font-semibold text-gray-700">New</span>;
  return <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${sc.tone}`}>{sc.score === null ? "New" : `${sc.label} · ${sc.score}`}</span>;
}

/** Delivery score card for a customer (all phones they used). */
export function CustomerScoreCard({ phones, compact = false }: { phones: (string | null | undefined)[]; compact?: boolean }) {
  const sc = useCustomerScore(phones);
  if (!sc) return null;
  if (compact) {
    return (
      <div className={`mt-2 rounded-xl px-3 py-2 text-sm ${sc.tone}`}>
        <p className="font-semibold">Delivery score: {sc.score === null ? "New customer" : `${sc.score}/100 · ${sc.label}`}</p>
        <p className="text-[13px]">{sc.advice}</p>
      </div>
    );
  }
  return (
    <section className="card p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">Delivery score</h2>
        <ScorePill sc={sc} />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
        <Box k="Delivered" v={sc.delivered} />
        <Box k="Missed attempts" v={sc.failed} bad={sc.failed > 0} />
        <Box k="Returned" v={sc.returned} bad={sc.returned > 0} />
        <Box k="Read, no reply" v={sc.ignored} bad={sc.ignored > 0} />
      </div>
      {sc.comments.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-taupe">Your comments</p>
          <ul className="mt-1 space-y-1">
            {sc.comments.map((c, i) => (
              <li key={i} className="flex items-start gap-2 text-sm">
                <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${c.tone === "bad" ? "bg-red-600 text-white" : c.tone === "good" ? "bg-green-600 text-white" : "bg-gray-200 text-gray-700"}`}>{c.tone === "bad" ? "-20" : c.tone === "good" ? "+5" : "0"}</span>
                <span className="min-w-0"><span dir="auto">{c.message}</span> <span className="text-xs text-taupe">· {c.order} · {new Date(c.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span></span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-3 text-sm text-taupe">{sc.advice}</p>
      <p className="mt-1 text-xs text-taupe">From their orders, WhatsApp replies, Bosta shipments and your comments on their orders in Shopify (paid and fulfilled orders count as delivered). 100 to start, minus 20 for each missed delivery attempt, 40 for each refused or returned parcel, 10 for each WhatsApp confirmation she read but did not answer within a day, and 20 for each bad comment you wrote; plus 5 for each good comment.</p>
    </section>
  );
}

function Box({ k, v, bad = false }: { k: string; v: number; bad?: boolean }) {
  return (
    <div className="rounded-xl bg-sand px-2 py-2">
      <p className="text-xs text-taupe">{k}</p>
      <p className={`text-sm font-semibold ${bad ? "text-danger" : ""}`}>{v}</p>
    </div>
  );
}
