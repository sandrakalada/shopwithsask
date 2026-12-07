# Replace sold-out product links/images in blog posts (EN + AR) with similar in-stock products.
# Usage: python3 fix_blog_links.py [--apply]   (needs shop.py helper on PYTHONPATH)
import re, sys, json
from shop import g
APPLY="--apply" in sys.argv
SUMMER={"seahorse","crab","starfish","ice","cream","watermelon","popsicle","seaside","beach","summer","pineapple","bermuda","shorts","lobster","fish","tropical","sundress"}
stock={}
def prod(h):
  if h not in stock:
    p=g('query($h:String!){productByHandle(handle:$h){id title productType status totalInventory featuredMedia{preview{image{url}}}}}',{"h":h})["data"]["productByHandle"]
    stock[h]=p
  return stock[h]
def ok(h):
  p=prod(h); return bool(p and p["status"]=="ACTIVE" and p["totalInventory"]>0)
pool=[];c=None
while True:
  d=g('query($c:String){products(first:250,after:$c,query:"status:active inventory_total:>0"){pageInfo{hasNextPage endCursor} nodes{handle title productType}}}',{"c":c})["data"]["products"]
  pool+=d["nodes"]
  if not d["pageInfo"]["hasNextPage"]: break
  c=d["pageInfo"]["endCursor"]
OVERRIDE={"boho-floral-blouse":"patchwork-print-chiffon-blouse","colorful-patchwork-jacket":"patchwork-knit-sweater","color-block-corduroy-crop-shirt-jacket":"burgundy-military-button-cropped-jacket","pop-art-print-bomber-jacket":"black-red-faux-leather-varsity-jacket","bohemian-multicolor-statement-necklace":"amber-blue-pendant-necklace"}
ART_OVERRIDE={("how-to-wear-mini-skirt-winter","boho-patchwork-skirt"):"pink-floral-mini-skirt"}
def pick(old,used,art=None):
  o=ART_OVERRIDE.get((art,old)) or OVERRIDE.get(old)
  if o and o not in used and ok(o): return o
  op=prod(old); ow=set(old.split("-"))
  best=None;bs=-1
  for p in pool:
    if p["productType"]!=(op or {}).get("productType") or p["handle"] in used: continue
    w=set(p["handle"].split("-"))
    if w&SUMMER: continue
    s=len(w&ow)*2+(3 if ("mini" in ow and "mini" in w) else 0)
    if s>bs: best,bs=p["handle"],s
  return best
def artitle(pid):
  r=g('query($id:ID!){translatableResource(resourceId:$id){translations(locale:"ar"){key value}}}',{"id":pid})["data"]["translatableResource"]
  return {t["key"]:t["value"] for t in r["translations"]}.get("title")
def rewrite(body,old,new,newtitle):
  np=prod(new); img=((np.get("featuredMedia") or {}).get("preview") or {}).get("image",{}).get("url","")
  body=re.sub(r'(<a[^>]*href="/(?:ar/)?products/)'+re.escape(old)+r'("[^>]*>)(.*?)(</a>)',lambda m:m.group(1)+new+m.group(2)+newtitle+m.group(4),body,flags=re.S)
  body=body.replace("/products/"+old,"/products/"+new)
  if img:
    body=re.sub(r'<img[^>]*src="[^"]*/'+re.escape(old)+r'[^"]*"[^>]*>',lambda m:re.sub(r'src="[^"]*"','src="'+img+('&' if '?' in img else '?')+'width=900"',re.sub(r'alt="[^"]*"','alt="'+newtitle+' – Shop With Sask"',m.group(0))),body)
  return body
arts=g('{articles(first:100){nodes{id handle body}}}')["data"]["articles"]["nodes"]
log=[]
for a in arts:
  hs=list(dict.fromkeys(re.findall(r'/products/([a-z0-9\-]+)',a["body"])))
  bad=[h for h in hs if not ok(h)]
  if not bad: continue
  used=set(hs); en=a["body"]
  tr=g('query($id:ID!){translatableResource(resourceId:$id){translatableContent{key digest} translations(locale:"ar"){key value}}}',{"id":a["id"]})["data"]["translatableResource"]
  ar={t["key"]:t["value"] for t in tr["translations"]}.get("body_html")
  for old in bad:
    new=pick(old,used,a["handle"])
    if not new: log.append((a["handle"],old,"NO MATCH")); continue
    used.add(new); np=prod(new)
    en=rewrite(en,old,new,np["title"])
    if ar: ar=rewrite(ar,old,new,artitle(np["id"]) or np["title"])
    log.append((a["handle"],old,"->",new))
  if APPLY:
    e=g('mutation($id:ID!,$a:ArticleUpdateInput!){articleUpdate(id:$id,article:$a){userErrors{message}}}',{"id":a["id"],"a":{"body":en}})["data"]["articleUpdate"]["userErrors"]
    if ar:
      dig={c["key"]:c["digest"] for c in g('query($id:ID!){translatableResource(resourceId:$id){translatableContent{key digest}}}',{"id":a["id"]})["data"]["translatableResource"]["translatableContent"]}["body_html"]
      e2=g('mutation($id:ID!,$t:[TranslationInput!]!){translationsRegister(resourceId:$id,translations:$t){userErrors{message}}}',{"id":a["id"],"t":[{"locale":"ar","key":"body_html","value":ar,"translatableContentDigest":dig}]})["data"]["translationsRegister"]["userErrors"]
    else: e2=[]
    log.append((a["handle"],"saved",e,e2))
for l in log: print(*l)
