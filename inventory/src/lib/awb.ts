"use client";

import { imagesToPdf } from "./pdf";
import { supabase } from "./supabase";

/** Shipping label (Bosta, A6 thermal 100 x 150 mm) saved in storage bucket awb: upload, and load for preview + printing. */

/** Renders a PDF page to a PNG at print resolution (600 dpi) for the preview and iPhone printing. */
async function renderPdf(bytes: Uint8Array, dpi = 600) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
  const doc = await pdfjs.getDocument({ data: bytes.slice(), cMapUrl: "/pdfjs/cmaps/", cMapPacked: true, standardFontDataUrl: "/pdfjs/standard_fonts/" }).promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: dpi / 72 });
  const c = document.createElement("canvas");
  c.width = Math.round(vp.width);
  c.height = Math.round(vp.height);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return c.toDataURL("image/png");
}

export async function uploadAwb(shipmentId: string, pdf: Blob) {
  const path = `${shipmentId}.pdf`;
  const { error } = await supabase!.storage.from("awb").upload(path, pdf, { contentType: "application/pdf", upsert: true });
  if (error) throw error;
  try { (await caches.open("awb-v1")).put(`/awb-cache/${path}`, new Response(pdf)); } catch {}
  return path;
}

const blobToDataUrl = (b: Blob) =>
  new Promise<string>((res) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.readAsDataURL(b);
  });

/** Device copy first (works offline), then the cloud. Returns the preview image and the print PDF. */
export async function loadAwb(path: string): Promise<{ url: string; pdf: Blob } | null> {
  let blob: Blob | null = null;
  try {
    const hit = await (await caches.open("awb-v1")).match(`/awb-cache/${path}`);
    if (hit) blob = await hit.blob();
  } catch {}
  if (!blob) {
    const { data } = await supabase!.storage.from("awb").download(path);
    if (!data) return null;
    blob = data;
    try { (await caches.open("awb-v1")).put(`/awb-cache/${path}`, new Response(data)); } catch {}
  }
  if (path.endsWith(".pdf")) {
    const pdf = new Blob([blob], { type: "application/pdf" });
    // the preview picture is drawn once and kept, so the label shows instantly next time
    const key = `/awb-cache/${path}.png`;
    try {
      const hit = await (await caches.open("awb-v1")).match(key);
      if (hit) return { url: await blobToDataUrl(await hit.blob()), pdf };
    } catch {}
    const url = await renderPdf(new Uint8Array(await pdf.arrayBuffer()));
    try { (await caches.open("awb-v1")).put(key, new Response(await (await fetch(url)).blob())); } catch {}
    return { url, pdf };
  }
  const url = await blobToDataUrl(blob);
  return { url, pdf: await imagesToPdf([{ url, ratio: 150 / 100 }], 100, 150) };
}
