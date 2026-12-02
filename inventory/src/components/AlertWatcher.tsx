"use client";

import Link from "next/link";
import { useEffect, useSyncExternalStore } from "react";
import { alertStore, checkAlerts, isDeliveredAlert, unlockSound } from "@/lib/alerts";

export const useAlerts = () => useSyncExternalStore(alertStore.subscribe, alertStore.get, alertStore.server);

const isBad = (kind: string) => kind.startsWith("Cancelled") || /^(Nok|Bosta) problem$/.test(kind) || /^(?:Nok|Bosta): .*(undeliver|return|cancel|lost|damage|pending|refus|unsuccess|fail|attempt)/i.test(kind);
const tone = (kind: string) => (isBad(kind) ? "border-red-400 bg-red-50" : kind.startsWith("Change") || kind.endsWith("request") ? "border-amber-300" : /^(Nok|Bosta)/.test(kind) ? "border-sky-300" : "border-emerald-300");
/** delivered by Nok (first time): green celebration */
const isDelivered = isDeliveredAlert;
const isReturn = (kind: string) => kind === "Return request" || kind === "Exchange request";
const title = (kind: string) => (/^(Nok|Bosta|Usage)/.test(kind) || kind.startsWith("Payment") || isReturn(kind) ? kind : `WhatsApp: ${kind}`);
const CONFETTI = ["#1f7a4d", "#9e7856", "#f2c94c", "#56ccf2", "#eb5757", "#27ae60"];

/** Checks for new WhatsApp alerts every 15 seconds while the app is open; shows a pop up and plays a sound. */
export default function AlertWatcher() {
  const { fresh } = useAlerts();

  useEffect(() => {
    void checkAlerts();
    const t = setInterval(() => document.visibilityState === "visible" && void checkAlerts(), 15_000);
    const onShow = () => document.visibilityState === "visible" && void checkAlerts();
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("pointerdown", unlockSound, { passive: true });
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("pointerdown", unlockSound);
    };
  }, []);

  // pop ups close by themselves after 8 seconds (they stay in Alerts); a delivery stays until it is closed
  useEffect(() => {
    const ids = fresh.filter((a) => !isDelivered(a)).map((a) => a.id);
    if (!ids.length) return;
    const t = setTimeout(() => ids.forEach((id) => alertStore.dismiss(id)), 8_000);
    return () => clearTimeout(t);
  }, [fresh]);

  if (!fresh.length) return null;
  const party = fresh.find(isDelivered);
  // one pop up at a time so the page stays usable; the rest are counted and wait in Alerts
  const shown = party ? [party] : fresh.slice(-1);
  const more = fresh.length - shown.length;
  return (
    <div className="no-print pointer-events-none fixed inset-x-0 top-0 z-[60] flex flex-col items-center gap-2 px-3 pt-[calc(env(safe-area-inset-top)+8px)] lg:right-4 lg:left-auto lg:w-[420px] lg:items-end lg:px-0 lg:pt-16" aria-live="assertive">
      {party && (
        <div className="confetti pointer-events-none fixed inset-0 overflow-hidden" aria-hidden>
          {Array.from({ length: 40 }, (_, i) => (
            <span key={i} style={{ left: `${(i * 37) % 100}%`, background: CONFETTI[i % CONFETTI.length], animationDelay: `${(i % 10) * 0.12}s`, animationDuration: `${2.2 + (i % 5) * 0.35}s` }} />
          ))}
        </div>
      )}
      {shown.map((a) => isDelivered(a) ? (
        <div key={a.id} role="alert" className="pop-in pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-2xl bg-success p-4 text-white shadow-xl">
          <Link href="/alerts" onClick={() => alertStore.dismiss(a.id)} className="min-w-0 flex-1">
            <p className="text-[17px] font-bold">Delivered {a.order_name}</p>
            <p className="truncate text-sm opacity-90">{[a.customer, a.total ? `${Math.round(Number(a.total)).toLocaleString("en-US")} EGP collected` : ""].filter(Boolean).join(" · ")}</p>
            <p className="truncate text-xs opacity-80">Comes in the next Monday transfer{a.created_at ? ` · ${new Date(a.created_at).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : ""}</p>
          </Link>
          <button onClick={() => alertStore.dismiss(a.id)} className="-m-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/90 hover:bg-white/15" aria-label="Close">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      ) : (
        <div key={a.id} role="alert" className={`pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-2xl border-l-4 ${tone(a.kind)} bg-canvas p-3 shadow-xl ring-1 ring-line`}>
          <Link href={a.kind.startsWith("Payment") ? "/settlement" : isReturn(a.kind) ? "/returns" : "/alerts"} onClick={() => alertStore.dismiss(a.id)} className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold">{title(a.kind)}</p>
            <p className="truncate text-sm">
              {a.order_name}
              {a.customer ? ` · ${a.customer}` : ""}
            </p>
            {a.detail && <p className="truncate text-xs text-taupe">{a.detail}</p>}
          </Link>
          <button onClick={() => alertStore.dismiss(a.id)} className="-m-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-taupe active:bg-sand" aria-label="Close">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      ))}
      {more > 0 && (
        <div className="pointer-events-auto flex items-center gap-1 rounded-full bg-ink/90 py-1 pr-1 pl-3 text-sm text-white shadow-lg">
          <Link href="/alerts" onClick={() => fresh.forEach((a) => alertStore.dismiss(a.id))} className="py-1.5 font-semibold">
            +{more} more alert{more === 1 ? "" : "s"}
          </Link>
          <button onClick={() => fresh.forEach((a) => alertStore.dismiss(a.id))} className="min-h-9 rounded-full px-3 text-white/80 active:bg-white/15">Close all</button>
        </div>
      )}
    </div>
  );
}
