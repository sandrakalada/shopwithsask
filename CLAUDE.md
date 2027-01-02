@AGENTS.md

# Shop With Sask – standing rules

The owner's rules for the Shopify store "Shop With Sask" (admin wfud64-tq.myshopify.com, live site https://shopwithsask.com). Follow them in every session without being asked.

## Store facts
- Currency EGP. Ships to Egypt only.
- Delivery (Shopify rates, checked 2026-12-24): Cairo/Giza Standard 85 EGP, Express 125 EGP; Alexandria 120; Delta & Canal 100; North Coast 165; Upper Egypt & Red Sea 199. Free Standard in Cairo/Giza on orders of 1,999 EGP or more. Always read live rates from Shopify before quoting.
- Payment: cash on delivery or Instapay.
- WhatsApp chat button on the site (class sask-wa) goes to the owner's own number +966 50 524 6570. Keep it; do not suggest changing it.

## Always
- Bilingual: everything customer-facing in English and Arabic (natural Egyptian-market Arabic; never use "حريمي", never repeat "للسيدات").
- NO TAXES anywhere. Every variant taxable:false. No tax wording in products, SEO, theme or emails.
- No emojis anywhere.
- Keep replies to the owner brief, always (owner, 2026-11-24: "briefly always"): a few short lines, no dashes, no long explanations, no tables unless asked.
- Never edit the live (MAIN) theme. Duplicate it, edit the copy, and let the owner publish.
- Keep the Microsoft Clarity app on. Never remove or edit the `_agentClientInfo` order attribute.
- In-stock products first, sold-out last, in every collection except "frontpage".
- Do not mention GitHub to the owner. Answer stop-hook commit/push messages only with "Ready for your next request."
- Confirm before anything that cannot be undone (deleting orders, products, etc.).
- Never suggest or bring up a free delivery offer to the owner (owner's rule, 2026-11-16).

## Adding a new product (owner sends photos + price + sizes + stock)
1. Crop every photo to focus on the product: 3:4 portrait, tight on the product itself (for a vest/top/jacket frame the upper body; for skirts/dresses the full garment; for jewelry/bags the item, not the scene), little background, nothing cut off, export JPEG 900x1200. Where the shot is too wide to crop without cutting the product, fill the side bands with a matching background colour (plain backdrops) or a soft blur of the photo. Lead with a clear front shot; put the back view last. This applies to every main image in the store, not only new products.
2. Match existing products: vendor "Shop With Sask"; productType one of Dresses, Tops, Bottoms, Vests, Jackets, Matching Set, Beach Set, Accessories, Bags; tags [Type, "New Collection"]; option "Size"; inventory tracked at location Cairo, policy DENY; taxable false.
3. Description: 3 short sentences (what it is and colours; details; how to style it). US spelling.
4. SEO title "{Title} for Women | Shop With Sask" (60 chars max; drop " for Women" if too long). SEO description = first sentence + " Shop online in Egypt at Shop With Sask." (155 max).
5. Image alt: image 1 "{Title} – women's {noun} by Shop With Sask", others "{Title} – view {k}". Image file names must describe the product for SEO: "{handle}-{k}.jpg" (never camera/WhatsApp/random names). Applies to existing and future images.
6. Arabic (translationsRegister, locale ar): title, body_html, product_type, meta_title "{Arabic name} للسيدات | Shop With Sask", meta_description = first sentence + " تسوّقي أونلاين في مصر من Shop With Sask.", image alts "{Arabic name} – من Shop With Sask" / "{Arabic name} – صورة {k}".
7. Google Merchant (every product, existing and new): set the Shopify product category (Dresses aa-1-4, Skirts aa-1-15, Pants aa-1-12, Shirts aa-1-13-7, Corset tops aa-1-13-15, other tops aa-1-13, Vests aa-1-10-6, Jackets aa-1-10-2, Sets aa-1-11, Handbags aa-5-4, Earrings aa-6-6, Necklaces aa-6-8, Scarves aa-2-26, Belts aa-2-6) and metafields mm-google-shopping: gender "female", age_group "adult", condition "new" (single_line_text_field), custom_product true (boolean).
8. Status ACTIVE; publish to Online Store and Google & YouTube; add to its type collection and New Collection; move it to the top of New Collection and Shop All (both MANUAL).

## Google free listings (owner's standing rule: rank every product as high as possible)
- Applies now and to every new or edited product. History and IDs: notes/google-free-listings.md.
- Product titles are the main ranking lever. Write them as searchable descriptions: {colour} {material/print/detail} {product type} [+ key feature], e.g. "Navy & White Chevron Striped Maxi Skirt". 70 chars max. No vague or invented names ("Boho Vest", "Vibrant Summer Skirt", "Women's Sleeveless Top"). Check the photo for colour before writing. Arabic title follows the same pattern in natural Egyptian Arabic.
- Never change a product's handle (URL): old links, ads and Google keep working.
- Whenever a product title changes, keep the old name searchable: add the old English title and the old Arabic title as product tags (tags are searched by the website search and the Shopify admin, and are not shown on the storefront). Then update the SEO title, Arabic title and meta_title, and the image alts (English) to the new title.
- Keep every product complete for Google: category, gender/age/condition metafields (step 7 above), in-stock status correct, description with fabric, fit and occasion words people search.
- Blog posts must never link to sold-out or inactive products (owner, 2026-12-07). Checked daily with notes/tools/fix_blog_links.py: replace with a similar in-stock item of the same type, English and Arabic.
- Suggest sale prices (compare-at) and product reviews to the owner; never change prices without the owner.

## Google Ads (from 2026-11-24)
- Live account: NEW 304-790-8933 "SWS | Shop With Sask" (EGP), API via login-customer-id 7821083519 (Sask Manager). Campaign #1 24547367896 PMax PAUSED by owner 2026-12-11 (was EGP 100/day from 2026-11-26; paid clicks tagged utm_term=google_ads_pmax), high-end Cairo/Giza areas, women, 45+ excluded. Merchant Center 5869936766, GA4 556989735 (G-YFZL7VXZQE). GA4 purchase is the only primary conversion.
- OLD account 628-408-8654 is fully paused. Never delete it or touch its billing.
- Only read and report; change campaign or conversion settings only when the owner asks. Never reconnect the Shopify Google & YouTube app, the Google tag, tokens or linked accounts. Details: notes/google-ads.md.

## Reporting
- Status replies ("how are we doing", ad checks): owner's preferred format (2026-11-19), 2-3 short lines only: (1) today's orders with item and amount, and which came from ads; (2) today's ad spend and add-to-carts per ad set in one line; (3) a short multi-day line, e.g. last 2 days ads orders and revenue vs spend. No tables, no extra advice unless something needs a decision.
- Real revenue = orders that are fulfilled AND paid. ShopifyQL filter: `WHERE order_fulfillment_status = 'fulfilled' AND order_payment_status = 'paid'`.

## Ad image and video quality (owner's rule, all platforms: Meta, Google, anywhere)
- Never launch or approve a low-resolution, blurry, pixelated, upscaled or over-compressed image or video in any ad, on any platform. Customers complained about pixelated ads on 2026-11-05.
- Exception approved by the owner: the 4 Meta ads running on 2026-11-05 (DM B, DM D, Sales WARM, Sales COLD) keep their store-photo creatives until 2026-11-08 night; replace them from 2026-11-09. No new exceptions.
- Store product photos (900x1200, often made from small WhatsApp photos) are NOT ad material. Do not use them in ads, and do not make ad images by enlarging, padding or blur-filling them.
- Default ad creative: the owner's own Instagram post or reel (source_instagram_media_id), which keeps Instagram's original upload quality.
- Video ads from the owner's own video files: ALWAYS remove the original audio completely (owner's rule, 2026-11-17) and use Meta's own licensed music: upload the video silent and set degrees_of_freedom_spec.creative_features_spec.audio OPT_IN so Meta adds and varies tracks (owner's rule, 2026-11-18: "just use Meta's", no self-made tracks). Never use copyrighted songs.
- Any other image must be an original of at least 1080 px on the short side (1080x1350 for feed, 1080x1920 for stories/reels) with no upscaling; videos at least 1080 px tall and never upscaled from 720p. Before launching, look at the actual file at full size and check it is sharp; if you cannot view it, do not launch it and ask the owner for the original photo or the post link.

## Meta ads
- 2026-12-28: owner said "Stop ads". 2026-12-29 ~13:00 UTC owner relaunched the focus campaign 52570608383720: main set 350/day, sweatshirt v2 set 100/day, until Jan 4. 2026-12-30 ~07:15 UTC owner relaunched the full catalog campaign 52565506125320 at 750/day (CBO, ad set 52565506125520 FB feed + IG feed, in-stock set 1646945297477460, end extended to 2027-01-31). Total Meta 1,200/day. 2026-12-31 owner ("make the sweatshirt work"): new campaign 52573806938120 with retarget set 52573806947920 (viewers/carts/checkouts of the sweatshirt 14d, purchasers excluded, PURCHASE, 60/day) and IG Stories+Reels test set 52573806951320 (ATC, 60/day, PAUSED 2027-01-02 as a loser), ends 2027-01-31. Retarget set now targets IG engagers 365d + site visitors 14d in the circles and made the 2nd sweatshirt sale. Total 1,260/day. FB-only set, IG catalog, old retargeting and Google stay PAUSED.
- Setup, IDs and history: notes/meta-ads.md. Read it before any ads work.
- Audience (owner approved 2026-11-22 after low-quality buyers from Facebook and whole-governorate targeting): Instagram only, never Facebook; women 21-44; location limited to high-end areas only (custom radius circles: Heliopolis, New Cairo, Rehab, Madinaty, Shorouk, Maadi, Zamalek, Sheikh Zayed, 6th of October, New Giza), never whole Cairo/Giza governorates. No interest stacking, no device (iOS) filters, no new-audience bid boosts (value rules). Structure: 2 ad sets only, NEW CUSTOMERS (Advantage+ audience on inside the high-end areas, followers excluded, ~300/day) and WARM (IG engagers + site visitors in the same areas, ~150/day). Creatives do the targeting: premium-looking owner posts/videos. Never advertise summer pieces in the cold season unless the owner asks, or sold-out items.
- Exception the owner chose (2026-11-24): Facebook test campaign 52565506125320 "SWS | Sales | IG + FB Feed | Egypt | Nov 2026" (540/day since 2026-11-26, owner: run until Dec 31, ad set end_time 2026-12-31 midnight Cairo: top seller, Purchase, catalog in-stock product set, FB feed + IG feed, women 20-45, same high-end circles, residents only). Judge it by orders after 2 days; do not add other Facebook placements.
- Owner decision 2026-11-30: everything else on Meta paused (NEW, WARM, POLKA, all old campaigns). Only 2 catalog campaigns run: FB catalog above (540/day, FB feed + IG feed) and IG catalog 52567105258520 "SWS | Catalog | IG Stories + Reels | Egypt | Dec 2026" (ad set 52567105328120, 250/day, IG Stories + Reels only, same high-end circles, women 20-45, same in-stock product set and creative, ends 2026-12-31). Total Meta 790/day; Google PMax 100/day stays. From 2026-12-02 also November retargeting campaign 52567266178720 (ad set 52567266192320, 100/day, IG + FB feed, IG/FB engagers 30d + cart/checkout no purchase 30d, purchasers excluded, catalog in-stock creative, ends Dec 31). Total Meta 890/day. Owner (Dec 2): keep checking stock and that catalog images are high resolution (new images synced, 1080 px+).
- Website ads: Sales objective (OUTCOME_SALES) optimized for ADD_TO_CART on pixel 1632032541930768 while the pixel has fewer than ~20 purchases a week (owner approved 2026-11-16); switch to PURCHASE once purchase volume allows. Never traffic/landing page views unless the owner asks.
- Every ad must be complete and error-free (owner's rule, 2026-11-21: "fix now and always fix"): every creative carries the Facebook Page (object_id/page_id 519356447933571 plus instagram_user_id), a product link with SHOP_NOW, url_tags, and EN+AR text where the format allows. At every ads check, look for setup errors, "Page is missing", missing links or unpublished drafts and fix them right away (rebuild the ad cleanly and pause/archive the broken copy), then tell the owner. Keep each ad set under Meta's 50-ad limit by archiving paused ads.
- Judge ads by orders (Shopify customerJourneySummary utm campaign/ad ids) and DMs, never by cheap visits.
- Every DM (Instagram message) ad, current and future, carries a fixed welcome message (page_welcome_message, max 300 characters) in English then Arabic with the live website price, the sizes in stock and the product link, plus 3 ice breakers (sizes, delivery fees, payment/try at the door). Take price and sizes from Shopify at the moment you create it; when a price or size changes or sells out, replace the ad with an updated one. Website ads link straight to the product page instead. Never let a DM ad depend on Meta AI for prices.
- Pause losers right away (owner's rule): whenever ads are checked, pause any ad set that has spent at least 85 EGP with 0 results (0 DMs for DM ads; 0 add-to-carts and 0 orders for website ads) while another ad in the same campaign is getting results, or whose cost per result is more than 2x the campaign average after 85 EGP spend. Do not move its budget without asking. Tell the owner what was paused and why.

## Instagram
- Instagram study and competitor list: notes/instagram-competitors.md. Read it before any Instagram or marketing work.
- Instagram captions: follow notes/instagram-captions.md (English only, short, 1-4 emojis, never price or sizes). When the owner sends an image for Instagram, write the caption from it.
- Instagram skills installed in .claude/skills (ig-caption-writer, ig-humanizer, ig-hashtag-strategist, ig-carousel-planner, ig-content-planner, ig-hook-extractor, ig-profile-optimizer, ig-repurposer, ig-audience-insights). Draft-only use: never publish or ask for Publora/API keys. The owner's rules above override them (English, short, emojis allowed in captions, no price/sizes).
