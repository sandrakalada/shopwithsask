"use client";

import { matchesSearch } from "@/lib/search";

import { useSaved } from "@/lib/useSaved";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import QRCode from "qrcode";
import { db, newestFirst, type Product, type Variant } from "@/lib/db";
import { stickerLink, variantLabel } from "@/lib/stock";
import { imagesToPdf, isIOS, preparePdfPrint, preparePrint, printNow, savePdf } from "@/lib/pdf";
import { Header, Stepper, Thumb } from "@/components/ui";
import { CameraIcon, PrintIcon } from "@/components/Icons";

// Sticker: 50 x 30 mm. Drawn at 12 px per mm (600 x 360) for sharp thermal printing.
const W = 50, H = 30, PX = 12;

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number, lines: number) {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(t).width <= max) cur = t;
    else {
      if (cur) out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  if (out.length > lines) {
    out.length = lines;
    let last = out[lines - 1];
    while (ctx.measureText(last + "…").width > max && last.length) last = last.slice(0, -1);
    out[lines - 1] = last + "…";
  }
  return out;
}

let logoImg: Promise<HTMLImageElement> | null = null;
function loadLogo() {
  logoImg ??= new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = "/brand-wordmark.png";
  });
  return logoImg;
}

/** Product photo for the middle of the QR (Shopify CDN allows cross-origin canvas use); null if it can't load. */
function loadPhoto(url: string | null | undefined) {
  if (!url) return Promise.resolve(null);
  const src = url.includes("cdn.shopify.com") ? `${url}${url.includes("?") ? "&" : "?"}width=400` : url;
  return new Promise<HTMLImageElement | null>((res) => {
    const i = new Image();
    i.crossOrigin = "anonymous";
    i.onload = () => res(i);
    i.onerror = () => res(null);
    i.src = src;
  });
}

async function drawSticker(v: Variant, p: Product) {
  const c = document.createElement("canvas");
  c.width = W * PX;
  c.height = H * PX;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);

  // 2.5 mm safe margin on every edge in case the printer shifts the sticker
  const M = 2.5 * PX;

  // QR on the left: opens the product on the website from any phone camera
  const qrSize = 23 * PX;
  const qr = document.createElement("canvas");
  // high error correction so the product photo in the middle does not stop it scanning
  await QRCode.toCanvas(qr, stickerLink(v, p.handle), { margin: 0, width: qrSize, errorCorrectionLevel: "H" });
  const qy = (c.height - qrSize) / 2;
  ctx.drawImage(qr, M, qy, qrSize, qrSize);
  const photo = await loadPhoto(v.image_url ?? p.image_url);
  if (photo) {
    // tight square crop on the garment (middle of the photo), 28% of the QR width, on a white frame
    const s = Math.round(qrSize * 0.28), pad = Math.round(0.5 * PX);
    const px = M + (qrSize - s) / 2, py = qy + (qrSize - s) / 2;
    ctx.fillStyle = "#fff";
    ctx.fillRect(px - pad, py - pad, s + 2 * pad, s + 2 * pad);
    const side = Math.round(Math.min(photo.width, photo.height) * 0.55);
    const sx = (photo.width - side) / 2, sy = Math.max(0, Math.min(photo.height - side, photo.height * 0.48 - side / 2));
    // thermal printers print only black dots: lighten the photo and dither it at the printer's own 8 dots per mm,
    // so it prints as a clear picture instead of a dark blob
    const d = Math.round((s * 8) / PX), t = document.createElement("canvas");
    t.width = t.height = d;
    const tc = t.getContext("2d")!;
    tc.imageSmoothingQuality = "high";
    tc.drawImage(photo, sx, sy, side, side, 0, 0, d, d);
    const im = tc.getImageData(0, 0, d, d), px8 = im.data, g = new Float32Array(d * d);
    for (let i = 0; i < d * d; i++) g[i] = (0.299 * px8[i * 4] + 0.587 * px8[i * 4 + 1] + 0.114 * px8[i * 4 + 2]) / 255;
    // stretch the contrast (3rd to 97th percentile) so the garment stands out from the background
    const sorted = Array.from(g).sort((a, b) => a - b), lo = sorted[Math.floor(d * d * 0.03)], hi = sorted[Math.floor(d * d * 0.97)];
    for (let i = 0; i < d * d; i++) {
      const l = Math.min(1, Math.max(0, (g[i] - lo) / Math.max(0.001, hi - lo)));
      g[i] = 255 * Math.min(1, Math.pow(l, 0.6) * 1.15); // brighter mid-tones
    }
    for (let y = 0; y < d; y++) for (let x = 0; x < d; x++) {
      const i = y * d + x, o = g[i] < 128 ? 0 : 255, e = g[i] - o;
      g[i] = o;
      if (x + 1 < d) g[i + 1] += (e * 7) / 16;
      if (y + 1 < d) { if (x > 0) g[i + d - 1] += (e * 3) / 16; g[i + d] += (e * 5) / 16; if (x + 1 < d) g[i + d + 1] += e / 16; }
    }
    for (let i = 0; i < d * d; i++) { px8[i * 4] = px8[i * 4 + 1] = px8[i * 4 + 2] = g[i]; px8[i * 4 + 3] = 255; }
    tc.putImageData(im, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(t, px, py, s, s);
    ctx.imageSmoothingEnabled = true;
  }

  const x = M + qrSize + 2 * PX, max = c.width - x - M;
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";
  const font = (w: number, size: number) => `${w} ${size}px -apple-system, "Helvetica Neue", Arial, sans-serif`;

  const logo = await loadLogo();
  const lh = 3.2 * PX;
  ctx.drawImage(logo, x, M + 0.4 * PX, Math.min((logo.width / logo.height) * lh, max), lh);
  ctx.font = font(600, 25);
  let y = M + 4.8 * PX;
  for (const line of wrap(ctx, stickerTitle(p.title, v.title), max, 3)) {
    ctx.fillText(line, x, y);
    y += 29;
  }
  ctx.font = font(700, 30);
  ctx.fillText(variantLabel(v.title), x, c.height - M - 7.2 * PX);
  ctx.font = font(600, 25);
  ctx.fillText(v.sku ? `SKU ${v.sku}` : v.barcode, x, c.height - M - 3.4 * PX);
  return c.toDataURL("image/png");
}

type Row = { key: string; v: Variant; p: Product; img: string | null; copies: number; selected: boolean };

function Labels() {
  const params = useSearchParams();
  const productId = params.get("product");
  const variantId = params.get("variant");
  const [scope, setScopeRaw] = useState<"one" | "product" | "instock" | "all">(variantId ? "one" : productId ? "product" : "instock");
  // In stock / All items is remembered on this phone
  const [savedScope, setSavedScope] = useSaved<"instock" | "all">("labels-scope", "instock");
  useEffect(() => { if (!variantId && !productId) setScopeRaw(savedScope); }, [savedScope, variantId, productId]);
  const setScope = (v: "one" | "product" | "instock" | "all") => { setScopeRaw(v); if (v === "instock" || v === "all") setSavedScope(v); };
  const [q, setQ] = useSaved<string>("labels-q", "", null, "session");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<{ sig: string; pdf: Blob } | null>(null);
  const [progress, setProgress] = useState<[number, number] | null>(null);

  const data = useLiveQuery(async () => {
    const [products, variants] = await Promise.all([db.products.toArray(), db.variants.toArray()]);
    return { pmap: new Map(products.map((p) => [p.id, p])), variants };
  }, []);

  // one row per size in scope; copies default to pieces in stock
  useEffect(() => {
    if (!data) return;
    const list: Row[] = [];
    for (const v of data.variants) {
      const p = data.pmap.get(v.product_id);
      if (!p || v.archived || p.archived) continue;
      if (scope === "one" && v.id !== variantId) continue;
      if (scope === "product" && v.product_id !== productId) continue;
      if (scope === "instock" && v.quantity <= 0) continue;
      list.push({ key: `${v.id}|${v.sku}|${p.title}`, v, p, img: null, copies: Math.max(1, v.quantity), selected: scope === "one" || scope === "product" });
    }
    list.sort((a, b) => newestFirst(a.p, b.p) || a.v.title.localeCompare(b.v.title));
    setRows((old) => {
      const prev = new Map(old.map((r) => [r.key, r]));
      return list.map((r) => ({ ...r, ...(prev.get(r.key) ? { img: prev.get(r.key)!.img, copies: prev.get(r.key)!.copies, selected: prev.get(r.key)!.selected } : {}) }));
    });
  }, [data, scope, productId, variantId]);

  // draw sticker previews lazily (first 60 straight away, the rest in the background)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const r of rows) {
        if (cancelled) return;
        if (r.img) continue;
        const img = await drawSticker(r.v, r.p);
        if (cancelled) return;
        setRows((list) => list.map((x) => (x.key === r.key ? { ...x, img } : x)));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rows.map((r) => r.key + (r.img ? "1" : "0")).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const chosen = rows.filter((r) => r.selected);
  const images = chosen.flatMap((r) => (r.img ? Array(r.copies).fill(r.img) : []));
  const waitingImages = chosen.some((r) => !r.img);
  const sig = chosen.map((r) => `${r.key}x${r.copies}`).join(",");

  // keep the print sheet and the PDF ready so Print / Share open instantly on the tap.
  // Waits until you stop tapping, then builds in small steps (no freezing on "Select all").
  useEffect(() => {
    if (waitingImages || !images.length) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      preparePrint(images, W, H);
      setBusy(true);
      setProgress([0, images.length]);
      try {
        const pdf = await imagesToPdf(images.map((url) => ({ url, ratio: H / W })), W, H, (d, n) => !cancelled && setProgress([d, n]), () => cancelled);
        if (!cancelled) {
          setFile({ sig, pdf });
          preparePdfPrint(pdf);
        }
      } catch {
        /* selection changed while building */
      }
      if (!cancelled) {
        setBusy(false);
        setProgress(null);
      }
    }, 700);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [sig, waitingImages]); // eslint-disable-line react-hooks/exhaustive-deps

  const term = q.trim().toLowerCase();
  const visible = term ? rows.filter((r) => matchesSearch(term, [r.p.title, r.p.title_ar, r.p.product_type, r.v.sku, r.v.barcode, r.v.title])) : rows;
  const set = (key: string, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const fileReady = !!file && file.sig === sig && !busy;
  // desktop prints the finished PDF (clean, no browser header/footer); iPhone prints the prepared sheet
  const ready = !!images.length && !waitingImages && (isIOS() || fileReady);

  return (
    <>
      <Header title="Barcode stickers" back="/items" />
      <main className="space-y-3 p-4 pb-40">
        <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
          {variantId && <Chip on={scope === "one"} onClick={() => setScope("one")}>This size</Chip>}
          {productId && <Chip on={scope === "product"} onClick={() => setScope("product")}>This item</Chip>}
          <Chip on={scope === "instock"} onClick={() => setScope("instock")}>In stock</Chip>
          <Chip on={scope === "all"} onClick={() => setScope("all")}>All items</Chip>
        </div>
        <div className="flex gap-2">
          <input className="field flex-1" type="search" placeholder="Search name or SKU" value={q} onChange={(e) => setQ(e.target.value)} />
          <Link href="/find?for=labels" className="btn-light min-h-11 w-12 shrink-0 px-0" aria-label="Find the product with a photo" title="Find with a photo">
            <CameraIcon className="h-5 w-5" />
          </Link>
        </div>
        <div className="flex items-center justify-between px-1 text-[13px]">
          <span className="text-taupe">
            {chosen.length} of {rows.length} selected · {chosen.reduce((t, r) => t + r.copies, 0)} stickers
          </span>
          <span className="flex gap-1 font-semibold text-caramel">
            <button className="-my-2 min-h-11 px-2" onClick={() => setRows((l) => l.map((r) => (visible.includes(r) ? { ...r, selected: true } : r)))}>Select all</button>
            <button className="-my-2 min-h-11 px-2" onClick={() => setRows((l) => l.map((r) => ({ ...r, selected: false })))}>None</button>
          </span>
        </div>

        <ul className="card divide-y divide-line overflow-hidden lg:grid lg:grid-cols-2 lg:divide-y-0 lg:gap-px lg:bg-line">
          {visible.slice(0, 300).map((r) => (
            <li key={r.key} className="flex items-center gap-3 bg-surface px-3 py-2.5">
              <button
                onClick={() => set(r.key, { selected: !r.selected })}
                className={`-m-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-clip-content p-2.5 ring-2 ring-inset ring-offset-0 ${r.selected ? "bg-ink text-white ring-ink" : "ring-line"}`}
                aria-label={`${r.selected ? "Unselect" : "Select"} ${r.p.title} ${variantLabel(r.v.title)}`}
                aria-pressed={r.selected}
              >
                {r.selected && (
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="m5 12 4 4 10-10" />
                  </svg>
                )}
              </button>
              <Thumb src={r.v.image_url ?? r.p.image_url} size={44} zoom={r.p.images?.length ? r.p.images : true} />
              <button className="min-w-0 flex-1 text-left" aria-label={`${r.selected ? "Unselect" : "Select"} sticker ${variantLabel(r.v.title)}`} onClick={() => set(r.key, { selected: !r.selected })}>
                {r.img ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={r.img} alt={`Sticker for ${r.p.title}`} className="w-full max-w-[220px] rounded-[6px] ring-1 ring-line" />
                ) : (
                  <div className="aspect-[5/3] w-full max-w-[220px] animate-pulse rounded-[6px] bg-sand" />
                )}
                {r.v.quantity <= 0 && <span className="mt-1 inline-block rounded-md bg-danger/10 px-1.5 py-0.5 text-[11px] font-semibold text-danger">Sold out · 0 in stock</span>}
              </button>
              <Stepper value={r.copies} label={`${r.p.title} copies`} onChange={(d) => set(r.key, { copies: Math.max(1, r.copies + d), selected: true })} />
            </li>
          ))}
          {!rows.length && <li className="p-4 text-sm text-taupe">Nothing to print here.</li>}
        </ul>
        <p className="px-1 text-[12px] text-taupe">The photo on the left is only shown here; the small photo inside the QR is printed. Stickers are 50 x 30 mm.</p>
      </main>

      <div className="no-print fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+60px)] z-30 px-3 lg:bottom-6 lg:left-64">
        <div className="mx-auto grid max-w-xl grid-cols-2 gap-2 rounded-2xl bg-canvas/90 p-2 shadow-[0_-4px_24px_rgba(0,0,0,0.08)] backdrop-blur-xl">
          <button className="btn-dark" disabled={!fileReady || !images.length} onClick={() => file && savePdf(file.pdf, `stickers-${images.length}.pdf`)}>
            {progress ? `Preparing ${progress[0]}/${progress[1]}` : images.length ? `Save PDF (${images.length})` : "Select stickers"}
          </button>
          <button className="btn-light" disabled={!ready} onClick={printNow}>
            <PrintIcon className="h-5 w-5" /> Print
          </button>
        </div>
      </div>
    </>
  );
}

/** "Boho Maxi Skirt in White, Black & Beige" + "Beige / Large" prints just "Boho Maxi Skirt": the colour is on the next line. */
function stickerTitle(title: string, variant: string) {
  if (!variant.includes(" / ")) return title;
  return title.replace(/\s+in\s+[A-Za-z]+(?:\s*(?:,|&|and)\s*[A-Za-z]+)+\s*$/i, "").trim() || title;
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className={`chip ${on ? "chip-on" : ""}`}>
      {children}
    </button>
  );
}

export default function LabelsPage() {
  return (
    <Suspense>
      <Labels />
    </Suspense>
  );
}
