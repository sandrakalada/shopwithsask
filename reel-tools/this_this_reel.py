"""'Look at this, this, this' product reel: cutout products popping in on cream with text beats, pop SFX, brand end card.
Usage: python3 -I this_this_reel.py config.json"""
import json, sys, math, subprocess, os, wave
import numpy as np, soundfile as sf
from scipy import signal
from PIL import Image, ImageDraw, ImageFont, ImageFilter
cfg=json.load(open(sys.argv[1])); B=cfg['brand']; W,H,FPS,SR=1080,1920,30,44100
SERIF=f'{B}/PlayfairDisplay-BoldItalic.ttf'; SANS=f'{B}/Montserrat-ExtraBold.ttf'; F4=f'{B}/ReadexPro-400.ttf'
CREAM=(246,241,234); BROWN=(56,46,39)
def font(f,s): return ImageFont.truetype(f,s)
def ease_back(t):  # overshoot pop
    t=min(1,max(0,t)); c=1.7; return 1+(c+1)*(t-1)**3+c*(t-1)**2
bgc=Image.new('RGB',(W,H),CREAM); d=ImageDraw.Draw(bgc)
yy=np.linspace(0,1,H)[:,None,None]; xx=np.linspace(-1,1,W)[None,:,None]
bg=np.array(CREAM,float)[None,None,:]*(1-0.05*(xx**2+((yy-0.5)*1.3)**2)); BG=Image.fromarray(np.clip(bg,0,255).astype(np.uint8))
def text_layer(words,size,font_path,color,y,reveal):
    im=Image.new('RGBA',(W,H),(0,0,0,0)); d=ImageDraw.Draw(im); fo=font(font_path,size)
    txt=' '.join(words); tw=d.textlength(txt,font=fo); x=(W-tw)/2
    for k,wd in enumerate(words):
        a=min(1,max(0,(reveal-k*0.12)/0.18)); 
        if a>0: d.text((x,y+int((1-a)*14)),wd,font=fo,fill=color+(int(255*a),))
        x+=d.textlength(wd+' ',font=fo)
    return im
frames=[]; cues=[]
def now(): return len(frames)/FPS
def beat(seconds,draw):
    n=int(round(seconds*FPS))
    for i in range(n): frames.append(draw(i/FPS,seconds))
# 1. intro beats
for words,dur in cfg['intro']:
    cues.append((now(),'soft'))
    beat(dur,lambda t,dd,w=words: Image.alpha_composite(BG.convert('RGBA'),text_layer(w,120,SERIF,BROWN,int(H*0.44),t*3)).convert('RGB'))
# 2. products
cuts=[Image.open(p).convert('RGBA') for p in cfg['products']]
for k,(im,dur) in enumerate(zip(cuts,cfg['durs'])):
    last=k==len(cuts)-1; cues.append((now(),'pop'))
    lab_top = (k%2==0)
    maxw,maxh=W*0.74,H*0.48
    r=min(maxw/im.width,maxh/im.height); base=im.resize((int(im.width*r),int(im.height*r)),Image.LANCZOS)
    flush_top=cfg.get('flush_top',{}).get(str(k),False)
    def draw(t,dd,base=base,lab_top=lab_top,last=last,flush_top=flush_top):
        f=BG.convert('RGBA'); s=0.6+0.4*ease_back(t/0.28); s*=1+0.015*t
        im2=base.resize((max(1,int(base.width*s)),max(1,int(base.height*s))),Image.BILINEAR)
        cy=H*0.52+math.sin(t*3)*6
        x=int(W/2-im2.width/2); y=0 if flush_top else int(cy-im2.height/2)
        sh=Image.new('RGBA',(W,H),(0,0,0,0)); sd=ImageDraw.Draw(sh)
        if not flush_top: sd.ellipse((W/2-im2.width*0.36,y+im2.height-10,W/2+im2.width*0.36,y+im2.height+36),fill=(56,46,39,60)); sh=sh.filter(ImageFilter.GaussianBlur(18))
        f.alpha_composite(sh); f.alpha_composite(im2,(x,y))
        if last:
            f.alpha_composite(text_layer(cfg['last_words'],108,SERIF,BROWN,int(H*0.80),max(0,t-0.25)*3))
        else:
            ty=int(H*0.14) if lab_top else int(H*0.80)
            if flush_top: ty=int(H*0.80)
            f.alpha_composite(text_layer(['this'],110,SERIF,BROWN,ty,t*5))
        return f.convert('RGB')
    beat(dur,draw)
# 3. end card with soft dissolve
logo=Image.open(f'{B}/logo-dark.png'); end=Image.new('RGB',(W,H),CREAM); d=ImageDraw.Draw(end)
lg=logo.resize((560,int(560*logo.height/logo.width)),Image.LANCZOS); end.paste(lg,(260,780),lg)
for yy2,tx,f,sz in [(1000,'S T Y L E   W I T H O U T   L I M I T S',F4,30),(1500,'shopwithsask.com',F4,34)]:
    fo=font(f,sz); d.text(((W-d.textlength(tx,font=fo))/2,yy2),tx,font=fo,fill=BROWN)
cues.append((now()-0.3,'whoosh'))
for i in range(12): frames[-12+i]=Image.blend(frames[-12+i],end,(i+1)/12)
frames+=[end]*int(2.2*FPS)
total=len(frames)/FPS
# audio: earshot takes at the cues
L=int(total*SR); mix=np.zeros(L+SR)
def load(p,g):
    x,sr=sf.read(p,always_2d=True); x=x.mean(axis=1)
    if sr!=SR: x=signal.resample_poly(x,SR,sr)
    return x*10**(g/20)
S={k:load(v[0],v[1]) for k,v in cfg['sfx'].items()}
for t,name in cues:
    x=S[name]; i=int(max(0,t)*SR); mix[i:i+len(x)]+=x[:len(mix)-i]
mix=mix[:L]; mix=mix/max(1e-6,np.max(np.abs(mix)))*0.85
wav=cfg['out']+'.wav'
with wave.open(wav,'w') as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes((mix*32767).astype('<i2').tobytes())
p=subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(FPS),'-i','-','-i',wav,
   '-af','loudnorm=I=-16:TP=-1.5','-vf','format=yuv420p','-c:v','libx264','-preset','medium','-crf','18','-c:a','aac','-b:a','160k','-ac','2','-shortest','-movflags','+faststart',cfg['out']],stdin=subprocess.PIPE)
for f in frames: p.stdin.write(f.tobytes())
p.stdin.close(); p.wait(); os.remove(wav); print(round(total,2))
