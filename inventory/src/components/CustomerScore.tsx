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
      <p className="mt-3 text-sm text-taupe">{sc.advice}</p>
      <p className="mt-1 text-xs text-taupe">From their orders, WhatsApp replies and Bosta shipments (paid and fulfilled orders count as delivered). 100 to start, minus 20 for each missed delivery attempt, 40 for each refused or returned parcel, and 10 for each WhatsApp confirmation she read but did not answer within a day.</p>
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
