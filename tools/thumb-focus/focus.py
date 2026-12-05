import json, cv2, numpy as np
d=json.load(open('prods.json'))
det=cv2.FaceDetectorYN.create('models/y2.onnx','',(320,320),0.6,0.3,5000)
CARD=1.25  # card height/width (4:5)
out={}
def window_to_focus(a,b,cx,img_ar,zmax=1.9):
    # a,b: wanted top/bottom as fractions of image height; cx: wanted centre x fraction
    # image is drawn 'cover' in a 4:5 card: visible height fraction at zoom 1
    vis=min(1.0,CARD/img_ar)  # img_ar = h/w
    z=vis/max(b-a,0.05)
    z=max(1.0,min(zmax,z))
    if z<1.1: return None
    # visible window (in image fractions) at zoom z is centred on the transform origin mapping
    hv=vis/z; wv=1/z
    top=min(max((a+b)/2-hv/2,(1-vis)/2),(1+vis)/2-hv)
    left=min(max(cx-wv/2,0),1-wv)
    # origin o: window start = o - o/z within the drawn box -> convert box coords
    # vertical box spans image [(1-vis)/2, (1+vis)/2]
    ty=(top-(1-vis)/2)/vis  # window start in box fraction
    oy=ty/(1-1/z); ox=left/(1-1/z)
    return f"{ox*100:.0f}% {oy*100:.0f}% {z:.2f}"
stats={}
for x in d:
    t=x['t']
    if t in ('Accessories','Bags'): continue
    im=cv2.imread(f"img/{x['id']}.jpg")
    if im is None: continue
    h,w=im.shape[:2]
    det.setInputSize((w,h))
    _,faces=det.detect(im)
    if faces is None or len(faces)==0:
        stats[t+':noface']=stats.get(t+':noface',0)+1; continue
    f=max(faces,key=lambda r:r[2]*r[3])
    fx,fy,fw,fh=f[:4]/np.array([w,h,w,h])
    cx=fx+fw/2; chin=fy+fh
    if t in ('Tops','Jackets','Vests'):
        a=fy+0.35*fh; b=chin+4.0*fh
    elif t=='Bottoms':
        a=chin+1.6*fh; b=1.0
    else:
        a=fy-0.15*fh; b=1.0
    a=max(a,0); b=min(b,1.0)
    r=window_to_focus(a,b,cx,h/w,1.6 if t=='Bottoms' else 1.9)
    if r: out[x['id']]=r
    stats[t]=stats.get(t,0)+1
json.dump(out,open('focus.json','w'),indent=0)
print(stats, len(out))
