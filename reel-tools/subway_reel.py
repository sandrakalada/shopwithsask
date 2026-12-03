"""Subway-window build-up reel: 8 frames swap on the beat, title over the full car, dimmed outro with the logo.
Usage: python3 -I subway_reel.py FRAMES_DIR REFERENCE_AUDIO.mp4 BRAND_DIR OUT_PREFIX"""
import sys, subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageEnhance, ImageFilter
FR,REF,B,OUT=sys.argv[1:5]; FPS=30
src=[Image.open(f'{FR}/{i:02d}.png').convert('RGB') for i in range(1,9)]
# timeline (seconds): frame swaps on the reference's beats
cuts=[0.0,2.0,3.25,4.25,5.25,6.0,6.75,7.5]; title_at=8.5; outro_at=10.0
dur=float(subprocess.run(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',REF],capture_output=True,text=True).stdout)
lg=Image.open(f'{B}/logo-white.png')
def title(f,a):
    W,H=f.size; ft=ImageFont.truetype(f'{B}/PlayfairDisplay-Regular.ttf',int(W*0.062)); s='STYLE WITHOUT LIMITS'
    lay=Image.new('RGBA',f.size,(0,0,0,0)); d=ImageDraw.Draw(lay); w=d.textlength(s,font=ft)
    sh=Image.new('RGBA',f.size,(0,0,0,0)); ds=ImageDraw.Draw(sh); ds.text(((W-w)/2,H*0.47),s,font=ft,fill=(0,0,0,int(150*a)))
    sh=sh.filter(ImageFilter.GaussianBlur(W*0.008)); d.text(((W-w)/2,H*0.47),s,font=ft,fill=(255,255,255,int(255*a)))
    out=f.convert('RGBA'); out.alpha_composite(sh); out.alpha_composite(lay); return out.convert('RGB')
def outro(f,a):
    W,H=f.size; f=ImageEnhance.Brightness(f).enhance(1-0.68*a); L=lg.resize((int(W*0.22),int(W*0.22*lg.height/lg.width)),Image.LANCZOS)
    L.putalpha(L.getchannel('A').point(lambda v:int(v*a))); f.paste(L,((W-L.width)//2,int(H*0.40)),L)
    d=ImageDraw.Draw(f); ft=ImageFont.truetype(f'{B}/ReadexPro-400.ttf',int(W*0.026)); s='shopwithsask.com'
    d.text(((W-d.textlength(s,font=ft))/2,int(H*0.40)+L.height+int(H*0.04)),s,font=ft,fill=(255,255,255,int(255*a))); return f
def vertical(img):
    # 9:16 canvas: the window image full width, brushed steel continued above and below from its own border
    W,H=1080,1920; im=img.resize((W,int(W*img.height/img.width)),Image.LANCZOS); top=(H-im.height)//2
    band_t=im.crop((0,0,W,max(8,int(im.height*0.05)))); band_b=im.crop((0,im.height-max(8,int(im.height*0.05)),W,im.height))
    can=Image.new('RGB',(W,H)); can.paste(band_t.resize((W,top),Image.BICUBIC),(0,0)); can.paste(band_b.resize((W,H-top-im.height),Image.BICUBIC),(0,top+im.height))
    a=np.array(can).astype(float); noise=np.random.default_rng(3).normal(0,5,(H,1,1)); a=np.clip(a+noise,0,255)
    can=Image.fromarray(a.astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2)); can.paste(im,(0,top)); return can
def render(mode,out):
    frames_src=[vertical(s) for s in src] if mode=='v' else [s.resize((1920,1080),Image.LANCZOS) for s in src]
    W,H=frames_src[0].size
    enc=subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(FPS),'-i','-','-i',REF,'-map','0:v','-map','1:a?',
        '-vf','format=yuv420p','-c:v','libx264','-preset','medium','-crf','17','-c:a','aac','-b:a','192k','-movflags','+faststart',out],stdin=subprocess.PIPE)
    for k in range(int(round(dur*FPS))):
        t=k/FPS; i=max(j for j,c in enumerate(cuts) if c<=t); f=frames_src[i]
        if t>=title_at: f=title(f,min(1,(t-title_at)/0.15))
        if t>=outro_at: f=outro(f,min(1,(t-outro_at)/0.4))
        enc.stdin.write(f.tobytes())
    enc.stdin.close(); enc.wait()
render('v',OUT+'-Reel-9x16.mp4'); render('h',OUT+'-16x9.mp4'); print('done',dur)
