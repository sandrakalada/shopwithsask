import json,sys
from PIL import Image
d={x['id']:x for x in json.load(open('prods.json'))}
f=json.load(open('focus.json'))
W,H=160,200
def card(pid,spec):
    im=Image.open(f'img/{pid}.jpg').convert('RGB')
    iw,ih=im.size
    s=max(W/iw,H/ih); im=im.resize((round(iw*s),round(ih*s)))
    l=(im.width-W)//2; t=(im.height-H)//2; im=im.crop((l,t,l+W,t+H))
    if spec:
        ox,oy,z=spec.split(); ox=float(ox[:-1])/100; oy=float(oy[:-1])/100; z=float(z)
        x0=ox*W*(1-1/z); y0=oy*H*(1-1/z)
        im=im.crop((x0,y0,x0+W/z,y0+H/z)).resize((W,H))
    return im
types=sys.argv[1].split(',')
ids=[i for i in d if d[i]['t'] in types][:int(sys.argv[2])]
cols=10; rows=(len(ids)+cols-1)//cols
sheet=Image.new('RGB',(cols*W,rows*H*2),'white')
for k,i in enumerate(ids):
    c,r=k%cols,k//cols
    sheet.paste(card(i,None),(c*W,r*2*H)); sheet.paste(card(i,f.get(i)),(c*W,r*2*H+H))
sheet.save(sys.argv[3])
