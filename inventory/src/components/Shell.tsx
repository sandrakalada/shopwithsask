"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, supabaseConfigured } from "@/lib/supabase";
import { startSync, syncNow, syncStore } from "@/lib/sync";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { BoxIcon, HomeIcon, ReceiptIcon, ScanIcon, UsersIcon } from "./Icons";
import Login from "./Login";
import SaveBar from "./SaveBar";
import { DesktopSidebar } from "./SideMenu";
import { Suspense } from "react";
import PullToRefresh from "./PullToRefresh";
import AlertWatcher from "./AlertWatcher";
import DialogHost from "./Dialog";
import { checkForUpdate } from "@/lib/version";

const tabs = [
  { href: "/", label: "Home", Icon: HomeIcon, match: ["/history", "/settings"] },
  { href: "/items", label: "Inventory", Icon: BoxIcon, match: ["/item", "/labels"] },
  { href: "/scan", label: "Scan", Icon: ScanIcon, match: [] },
  { href: "/orders", label: "Orders", Icon: ReceiptIcon, match: ["/order", "/invoice", "/ship"] },
  { href: "/customers", label: "Customers", Icon: UsersIcon, match: ["/customer"] },
];

const RoleContext = createContext<string>("staff");
/** "owner", "staff" or "shipping" (labels only) */
export const useRole = () => useContext(RoleContext);
const SHIPPING_PATHS = ["/orders", "/order"];

export function useSync() {
  return useSyncExternalStore(syncStore.subscribe, syncStore.get, syncStore.get);
}

export function SyncBadge() {
  const s = useSync();
  const pending = useLiveQuery(() => db.outbox.count(), [], 0);
  const label = s.running ? "Syncing" : !s.online ? (pending ? `Offline, ${pending} changes waiting` : "Offline") : s.error ? "Sync problem, tap to retry" : pending ? `${pending} changes waiting` : "Up to date";
  const color = !s.online ? "text-warn" : s.error ? "text-danger" : pending || s.running ? "text-caramel" : "text-success";
  return (
    <button onClick={() => void syncNow()} className={`flex h-11 min-w-11 items-center justify-center rounded-full active:bg-sand ${color}`} aria-label={label} title={label}>
      <svg viewBox="0 0 24 24" className={`h-[22px] w-[22px] ${s.running ? "animate-spin" : ""}`} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {s.running ? (
          <path d="M20 11a8 8 0 0 0-14.9-3M4 13a8 8 0 0 0 14.9 3M4 4v4h4M20 20v-4h-4" />
        ) : !s.online ? (
          <><path d="M7 18a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.6 1.5A3.8 3.8 0 0 1 17 18H7Z" /><path d="m4 4 16 16" /></>
        ) : (
          <><path d="M7 18a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.6 1.5A3.8 3.8 0 0 1 17 18H7Z" />{!pending && !s.error && <path d="m9.5 13 1.8 1.8 3.4-3.6" />}{!!pending && <path d="M12 11v4" />}</>
        )}
      </svg>
    </button>
  );
}

/** The sign-in saved on this phone (Supabase removes it on sign out or when it is revoked). */
function savedSession(): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem("sask-inventory-auth") ?? "null");
    return s?.user && s.refresh_token ? (s as Session) : null;
  } catch {
    return null;
  }
}

export default function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // pages opened inside the app (the Back button uses it: none means go up to the parent page)
  useEffect(() => {
    const w = window as unknown as { __saskNav?: number };
    w.__saskNav = (w.__saskNav ?? -1) + 1;
  }, [pathname]);

  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      const hadController = !!navigator.serviceWorker.controller;
      let reloaded = false;
      // a new version was installed: reload once so it shows straight away
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (hadController && !reloaded) {
          reloaded = true;
          location.reload();
        }
      });
      navigator.serviceWorker
        .register("/sw.js")
        .then((r) => {
          void r.update();
          document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void r.update());
        })
        .catch(() => {});
    }
    if (navigator.storage?.persist) void navigator.storage.persist();
    // newer version published? reload on open and whenever the app comes back to the screen
    void checkForUpdate();
    const onShow = () => document.visibilityState === "visible" && void checkForUpdate();
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    if (!supabase) return;
    // offline, Supabase keeps retrying the renewal for about 30 seconds before answering: open straight away instead
    // open straight away with the saved sign-in; renewing it online happens in the background
    const saved = savedSession();
    if (saved) setSession(saved);
    const timer = setTimeout(() => setSession((cur) => (cur === undefined ? savedSession() : cur)), 2500);
    supabase.auth.getSession().then(({ data }) => {
      clearTimeout(timer);
      // offline with an expired sign-in (it lasts an hour) Supabase cannot renew it and returns nothing:
      // keep using the saved sign-in so the app works offline; it renews as soon as there is a connection
      setSession((cur) => data.session ?? (cur || savedSession()));
      // pick up role changes (e.g. an account switched to labels-only) as soon as the app opens
      if (data.session && navigator.onLine) void supabase!.auth.refreshSession().catch(() => {});
    });
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s ?? (event === "SIGNED_OUT" ? null : savedSession()));
    });
    // back online: renew the sign-in, then send what was saved offline
    const onOnline = () => void supabase!.auth.getSession().then(({ data: d }) => d.session && setSession(d.session));
    window.addEventListener("online", onOnline);
    return () => {
      data.subscription.unsubscribe();
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    if (session.user.app_metadata?.role === "shipping") {
      // labels-only: keep no product, customer or invoice data on this phone
      void Promise.all([
        db.products.clear(), db.variants.clear(), db.customers.clear(), db.invoices.clear(), db.movements.clear(),
        // forget download positions so the data comes back if the account gets full access again
        db.meta.bulkDelete(["cursor:products", "cursor:variants", "cursor:movements", "cursor:customers", "cursor:invoices"]),
      ]);
    }
    startSync();
  }, [session]);

  if (!supabaseConfigured) {
    return (
      <main className="mx-auto max-w-md p-6 pt-16">
        <h1 className="text-xl font-semibold">Setup needed</h1>
        <p className="mt-2 text-sm text-taupe">
          Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to the project environment variables, then redeploy.
        </p>
      </main>
    );
  }
  if (session === undefined) return <div className="min-h-dvh" />;
  if (!session) return <Login />;

  const role = (session.user.app_metadata?.role as string) ?? "staff";
  const shippingOnly = role === "shipping";
  if (shippingOnly && !SHIPPING_PATHS.some((p) => pathname.startsWith(p))) {
    // labels-only account: everything else is off limits (the database enforces it too)
    if (typeof window !== "undefined") setTimeout(() => router.replace("/orders"), 0);
    return <div className="min-h-dvh" />;
  }
  const visibleTabs = shippingOnly ? tabs.filter((t) => t.href === "/orders") : tabs;

  return (
    <RoleContext.Provider value={role}>
    <div className="min-h-dvh">
      <Suspense>
        <DesktopSidebar />
      </Suspense>
      <div className="mx-auto max-w-xl pb-[calc(env(safe-area-inset-bottom)+76px)] lg:ml-64 lg:max-w-none lg:pb-10">{children}</div>
      {!shippingOnly && <SaveBar />}
      {!shippingOnly && <AlertWatcher />}
      <PullToRefresh />
      <DialogHost />
      <nav className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-line bg-canvas/85 backdrop-blur-xl backdrop-saturate-150 pb-safe lg:hidden" aria-label="Tabs">
        <ul className={`mx-auto grid max-w-xl ${shippingOnly ? "grid-cols-1" : "grid-cols-5"}`}>
          {visibleTabs.map(({ href, label, Icon, match }) => {
            const active = (href === "/" ? pathname === "/" : pathname.startsWith(href)) || match.some((m) => pathname.startsWith(m));
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`flex h-[52px] flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium transition-colors ${active ? "text-ink" : "text-faint"}`}
                >
                  <Icon className={`h-[25px] w-[25px] ${active ? "stroke-[2.1]" : ""}`} />
                  <span>{label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
    </RoleContext.Provider>
  );
}

