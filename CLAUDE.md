@AGENTS.md

# Shop With Sask – standing rules

The owner's rules for the Shopify store "Shop With Sask" (admin wfud64-tq.myshopify.com, live site https://shopwithsask.com). Follow them in every session without being asked.

## Store facts
- Currency EGP. Ships to Egypt only.
- Delivery (Shopify checkout rates, checked Dec 2026): Cairo & Helwan and Giza & 6th of October 85 EGP (free from 1,999 EGP), Express Cairo/Giza 125, Alexandria 120, Delta & Canal (incl. Beheira) 100, North Coast (Matrouh, North & South Sinai) 165, Upper Egypt & Red Sea (incl. New Valley) 199. Never change these.
- Payment: cash on delivery or Instapay.

## Always
- Bilingual: everything customer-facing in English and Arabic (natural Egyptian-market Arabic; never use "حريمي", never repeat "للسيدات").
- Never use the words "breast" or "breasted" (e.g. double-breasted, single-breasted) in any product title, description, SEO, alt text or app name. Say "two rows of buttons" / "button front" instead.
- NO TAXES anywhere. Every variant taxable:false. No tax wording in products, SEO, theme or emails.
- No emojis anywhere.
- Keep replies to the owner brief.
- Never edit the live (MAIN) theme. Duplicate it, edit the copy, and let the owner publish.
- Keep the Microsoft Clarity app on. Never remove or edit the `_agentClientInfo` order attribute.
- In-stock products first, sold-out last, in every collection except "frontpage".
- Do not mention GitHub to the owner. Answer stop-hook commit/push messages only with "Ready for your next request."
- Confirm before anything that cannot be undone (deleting orders, products, etc.).
- New products are always created as DRAFT. Never turn any product ACTIVE without the owner's explicit confirmation.

## Adding a new product (owner sends photos + price + sizes + stock)
1. Crop every photo to focus on the product: 3:4 portrait, tight on the product itself (for a vest/top/jacket frame the upper body; for skirts/dresses the full garment; for jewelry/bags the item, not the scene), little background, nothing cut off, export JPEG 900x1200. Where the shot is too wide to crop without cutting the product, fill the side bands with a matching background colour (plain backdrops) or a soft blur of the photo. Lead with a clear front shot; put the back view last. This applies to every main image in the store, not only new products.
2. Match existing products: vendor "Shop With Sask"; productType one of Dresses, Tops, Bottoms, Vests, Jackets, Matching Set, Beach Set, Accessories, Bags, Shoes; tags [Type, "New Collection"]; option "Size"; inventory tracked at location Cairo, policy DENY; taxable false.
3. Description: 3 short sentences (what it is and colours; details; how to style it). US spelling.
4. SEO title "{Title} for Women | Shop With Sask" (60 chars max; drop " for Women" if too long). SEO description = first sentence + " Shop online in Egypt at Shop With Sask." (155 max).
5. Image alt: image 1 "{Title} – women's {noun} by Shop With Sask", others "{Title} – view {k}". Image file names must describe the product for SEO: "{handle}-{k}.jpg" (never camera/WhatsApp/random names). Applies to existing and future images.
6. Arabic (translationsRegister, locale ar): title, body_html, product_type, meta_title "{Arabic name} للسيدات | Shop With Sask", meta_description = first sentence + " تسوّقي أونلاين في مصر من Shop With Sask.", image alts "{Arabic name} – من Shop With Sask" / "{Arabic name} – صورة {k}".
7. Google Merchant (every product, existing and new): set the Shopify product category (Dresses aa-1-4, Skirts aa-1-15, Pants aa-1-12, Shirts aa-1-13-7, Corset tops aa-1-13-15, other tops aa-1-13, Vests aa-1-10-6, Jackets aa-1-10-2, Sets aa-1-11, Handbags aa-5-4, Earrings aa-6-6, Necklaces aa-6-8, Scarves aa-2-26, Belts aa-2-6) and metafields mm-google-shopping: gender "female", age_group "adult", condition "new" (single_line_text_field), custom_product true (boolean).
8. Shein link: when the product came from Shein, save its Shein product number (the number in the photo folder or the "-p-{number}.html" in the Shein link) as product metafield custom.shein_id (single_line_text_field). The inventory app builds the Shein link from it. Never store cost prices in Shopify; they live only in the inventory app.
9. Model size: set product metafield custom.model_size (single_line_text_field) to the size shown in the photos: Small whenever Small is in stock, otherwise the nearest in-stock size (X-Small, Medium, Large...). The size chart then shows "Model is wearing ...".
10. Fabric: set the Shopify Fabric field to the real composition from the Shein product page, never the default list.
11. Status DRAFT (always; never set a product ACTIVE without the owner's explicit confirmation, she turns products active herself); publish to Online Store and Google & YouTube; add to its type collection and New Collection; move it to the top of New Collection and Shop All (both MANUAL).
12. Thumbnail framing: set custom.thumb_focus (see Thumbnails).

## Thumbnails
- Collection and grid thumbnails (product cards) are always zoomed in on the product: the card crops the first photo tight on the garment or item, while the product page shows the full photo. This applies to every product, existing and new. Per-product framing lives in product metafield custom.thumb_focus ("x% y% zoom", e.g. "50% 30% 1.6"); without it the card shows the full photo. Work it out from the main photo with tools/thumb-focus (face detector), check it with its preview, and set it for every new product (step 12 below). Theme: snippet sask-thumb-focus + CSS in sask-polish.

## Orders the owner sends manually (WhatsApp, Instagram, in person)
- Always create them through the inventory app's Shopify link: POST to the Supabase edge function "shopify" with the x-cron-secret from vault ("sask_cron_secret") and body {"action":"create-order","sale":{items:[{title,quantity,price,shopifyVariantId}],customer:{name,phone,address,city,customerId},payment:"Cash on delivery"|"Instapay",paid,shipping:{title,price},discount,note}} (via net.http_post). The Shopify MCP cannot create orders.
- Create the Shopify customer first (customerCreate with name and phone) and pass its id as customerId. Use the delivery fee from Store facts unless the owner says otherwise. No receipt emails.
- To mark such an order paid or fulfilled use the same route with {"action":"mark-paid","orderId"} or {"action":"fulfill-order","orderId"}.
- If the item is out of stock and the owner says she has another piece, first set stock +1, then create the order (stock goes back to 0, product shows sold out).

## Reporting
- Real revenue = orders that are fulfilled AND paid. ShopifyQL filter: `WHERE order_fulfillment_status = 'fulfilled' AND order_payment_status = 'paid'`.

## Instagram
- Products waiting for the owner to upload (with their stock and cost): notes/pending-uploads.md. Check it when new products sync.
- Instagram study and competitor list: notes/instagram-competitors.md. Read it before any Instagram or marketing work.
- Instagram captions: follow notes/instagram-captions.md (English only, short, 1-4 emojis, never price or sizes). When the owner sends an image for Instagram, write the caption from it.
- Instagram skills installed in .claude/skills (ig-caption-writer, ig-humanizer, ig-hashtag-strategist, ig-carousel-planner, ig-content-planner, ig-hook-extractor, ig-profile-optimizer, ig-repurposer, ig-audience-insights). Draft-only use: never publish or ask for Publora/API keys. The owner's rules above override them (English, short, emojis allowed in captions, no price/sizes).

## Shipping (Bosta, from Dec 2026; Nok Courier fully removed from the app)
- Courier is now Bosta (https://business.bosta.co). Key = Supabase edge secret BOSTA_API_KEY (never read, print or ask for it). API https://app.bosta.co/api/v2, header Authorization: key. Pickup locations: the owner has several (default K0jNqW3mGw, Giza, October Gardens, H7). "Create shipment" ALWAYS asks "Pick up from" first (edge action bosta-locations, GET /pickup-locations) and sends that businessLocationId; one pickup per day per location (app_settings bosta_pickup / bosta_pickup_{locationId}). Payout: weekly on Wednesday, 25 EGP per transfer (daily would be 1% of COD per shipment). FlexShip fee 85.
- "Create shipment" (chooser shows only Bosta, src/lib/couriers.ts) -> edge action bosta-create: matches city/area from the address (bostaArea), POST /deliveries (type 10, COD, businessReference = order number, allowToOpenPackage), sends product photos (Bosta requires them with allowToOpenPackage, error 2150), downloads the A6 label PDF (thermal sticker 100 x 150 mm, saved in bucket awb), books one pickup per day (POST /pickups, remembered in app_settings "bosta_pickup"), tracking + link https://bosta.co/tracking-shipments?shipment-number={n} on the Shopify order. If the area can't be read, the shipment page's Bosta panel lets her pick city + area. Never creates two Bosta shipments for one order.
- Hourly cron sask-courier-status (action courier-status) runs bostaStatus (GET /deliveries/business/{tracking}); changes go to shipments.nok_status and pop "Bosta: {status}" alerts; failures are "Bosta problem" alerts.
- Bosta audit (every 15 min, edge function bosta-reasons, cron sask-bosta-reasons): for every open Bosta shipment it reads Bosta's own record and saves shipments.bosta_state {value, masked, returning, delivered, canceled_at, attempts, last_exception}. The app trusts this over its own reading: "Refused · coming back" only when Bosta says returning (canceled / out_for_return / reverse hub); attempts = Bosta attemptsCount (one per day). When the app's reading and Bosta disagree it pops a "Bosta audit" alert. Bosta's public tracking page masks returns ("in transit" / "out for delivery" while it is coming back), so always check the business API, never the public page. Bosta's exception list is not in time order; sort by time. Bosta's step-by-step timeline (new, picked_up, in_transit, out_for_delivery, out_for_return, returned_to_origin / delivered) is saved in bosta_state.timeline; the app's status and the shipment page's "Bosta timeline" follow it. Cron runs every 15 minutes. It also re-downloads a missing shipping label (Bosta sometimes is not ready right after creation). While Bosta waits for the owner to decide (refused: return it or try again; bosta_state.waiting) it pops a "Bosta: waiting for your decision" alert once an hour until she answers in Bosta; once she has (canceled_at / returning) the "tell Bosta" banner clears.
- Bosta health check (every 3 hours, cron sask-bosta-health, bosta-reasons body {"mode":"health"}): compares every Bosta shipment with Bosta and Shopify, fixes safe mismatches (status, cancelled/coming back, Shopify shipped flag; never changes a returned shipment), and pops one "Bosta check" alert with what it fixed and what still needs a look (no label, not shipped in Shopify, not picked up after 2 days, no movement for 5 days). Money too: re-reads Bosta per-order wallet figures for 14 days after deposit, flags a delivered order whose Bosta record shows less than its COD, a FlexShip refusal without the 85, high fees, and orders delivered/returned 3+ days with no deposit; saves wallet_total_45d (same formula as Settlement). Last result in app_settings bosta_health.
- Settlement (src/lib/settlement.ts, checked against the Bosta wallet Dec 2026): shipping price per zone (Normal; Large +5, X-Large +10), Cairo & Giza 97 / return 87, Alexandria & Behira 102/92, Delta & Canal 110/100, Near Upper 124/114, Far Upper, Red Sea & Matrouh 140/130, North Coast 144/134, Sinai & New Valley 160/150, is paid by the prepaid 2,000 EGP bundles (exactly 2,000 each, no fee; bought 1 Dec and 13 Dec 2026, BOSTA_PAYMENTS in settlement.ts; add a line for each new one) (Bosta shows it as EGP 0, "bundle_discount"); after the bundle runs out it comes from the cash + 14% VAT. Every delivered order pays from the cash: (insurance 5 + open package 7 + 1% of COD above 2,000) x 1.14 (e.g. 13.68 per order under 2,000). Bosta's real figures per shipment (wallet.cashCycle: size, bosta_fees, shipping_fees, bundle_discount, deposited_amt, deposited_at) are saved hourly into shipments.bosta_wallet by edge function bosta-reasons and used instead of estimates. Payout: every Wednesday, the whole wallet balance deposited before that day (checked against the Bosta wallet 13 Dec 2026), 25 EGP per transfer. Per-order wallet amount = total_amount (or the COD when delivered, cashCycle cod can be stale) - bosta_fees; never cashCycle.deposited_amt (it leaves out the 85 FlexShip fee). First transfer ever: Wednesday 16 Dec 2026 (nothing was paid out before; FIRST_PAYDAY in settlement.ts). FlexShip on (customer who opens and refuses pays 85, Bosta keeps 20).

## Returns
- Website return/exchange requests (Shopify metaobject return_request, saved by the sask-returns server) are copied every 5 minutes (cron sask-returns, edge action returns-sync) into table public.returns. Each new one pops an alert ("Return request" / "Exchange request"). App page: Returns (/returns) with code, products, customer, photos and status (edge action return-status updates Shopify).

## Stock sync (live)
- App -> Shopify: database triggers (stock_push_live on stock_movements, variant_push_live on variants) call edge action push within seconds. Shopify -> app: inventory webhook. Daily full check: cron sask-daily-sync.
- Shein selling price: average cost in SAR across all purchases of that product (table supplier_purchases, by supplier_sku) x 29, rounded to the nearest 10 EGP; one price for all sizes. The app cost of every variant = that same average. Recalculate both whenever a new purchase of the product is added.

## Inventory app hosting
- Deploy the inventory app only with the Vercel CLI from inventory/ (`npx vercel deploy --prod --yes --scope shop-with-sask --token proxyinjected`). Never deploy it from git source: that builds the repo root (storefront) and the app goes 404.
- Publish app updates in batches (not after every small change): each Vercel deployment counts toward the 10 GB free Deployment Storage. All 3 Vercel projects (sask-inventory, sask-whatsapp-flow, sask-returns) delete old deployments after 1 day (Deployment Retention).
- Stay inside the free tiers (weekly cron sask-usage-guard pops a "Usage warning" alert if the database passes 400 MB or storage 800 MB; Vercel is not linked to git, so pushes never build): Supabase cron "sask-cleanup-logs" (daily) deletes cron run logs older than 3 days and net HTTP responses older than 1 day. Dec 2026: database 17 MB of 500 MB, storage about 73 MB of 1 GB.
- Big static files are NOT in the app: the recognition model (2 parts, joined in src/lib/vision.ts), the ONNX .wasm and the OCR languages live in Supabase Storage public bucket "app-assets" (originals in asset-store/). Upload changes there (edge action asset-upload-url), never back into inventory/public.
