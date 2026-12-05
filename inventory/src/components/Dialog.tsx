"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

/** In-app replacements for window.confirm / prompt / alert. The native dialogs freeze the iPhone home-screen app
 * (it stops responding and has to be closed), so every question goes through this sheet instead. */
type Req = { kind: "confirm" | "prompt" | "alert"; message: string; ok: string; danger: boolean; value: string; done: (v: string | boolean | null) => void };

let current: Req | null = null;
const queue: Req[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const store = { subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)), get: () => current };

function open(r: Req) {
  if (current) queue.push(r);
  else current = r;
  emit();
}
function close(v: string | boolean | null) {
  const r = current;
  current = queue.shift() ?? null;
  emit();
  r?.done(v);
}

/** Yes / no question. Resolves true for OK. */
export const ask = (message: string, o: { ok?: string; danger?: boolean } = {}) =>
  new Promise<boolean>((done) => open({ kind: "confirm", message, ok: o.ok ?? "OK", danger: !!o.danger, value: "", done: (v) => done(v === true) }));
/** Text question. Resolves the text, or null when cancelled. */
export const askText = (message: string, value = "", o: { ok?: string; type?: string } = {}) =>
  new Promise<string | null>((done) => open({ kind: "prompt", message, ok: o.ok ?? "OK", danger: false, value, done: (v) => done(typeof v === "string" ? v : null) }));
/** Message with one OK button. */
export const tell = (message: string) => new Promise<void>((done) => open({ kind: "alert", message, ok: "OK", danger: false, value: "", done: () => done() }));

export default function DialogHost() {
  const r = useSyncExternalStore(store.subscribe, store.get, () => null);
  const input = useRef<HTMLInputElement>(null);
  const okBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!r) return;
    const t = setTimeout(() => (r.kind === "prompt" ? input.current?.focus() : okBtn.current?.focus()), 50);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(r.kind === "prompt" ? null : false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [r]);

  if (!r) return null;
  const submit = () => close(r.kind === "prompt" ? input.current?.value ?? "" : true);
  return (
    <div className="no-print fixed inset-0 z-[100] flex items-end justify-center bg-black/40 p-3 pb-[calc(env(safe-area-inset-bottom)+12px)] sm:items-center" onClick={() => close(r.kind === "prompt" ? null : false)}>
      <form
        role="alertdialog"
        aria-modal="true"
        className="w-full max-w-sm rounded-2xl bg-canvas p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p className="whitespace-pre-line text-[15px] leading-snug">{r.message}</p>
        {r.kind === "prompt" && <input ref={input} className="field mt-3" defaultValue={r.value} />}
        <div className="mt-5 flex gap-2">
          {r.kind !== "alert" && (
            <button type="button" className="btn-light min-h-11 flex-1 rounded-xl" onClick={() => close(r.kind === "prompt" ? null : false)}>
              Cancel
            </button>
          )}
          <button ref={okBtn} type="submit" className={`min-h-11 flex-1 rounded-xl font-semibold ${r.danger ? "bg-red-600 text-white" : "bg-ink text-cream"}`}>
            {r.ok}
          </button>
        </div>
      </form>
    </div>
  );
}
