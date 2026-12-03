"""Exact recreation of the 'Heyyy / stop hand / Look at / This...This / Anddddd / This' reel with the owner's frames.
Usage: python3 -I exact_hands_reel.py FRAMES_DIR REFERENCE.mp4 BRAND_DIR OUT.mp4"""
import sys, subprocess, math
from PIL import Image, ImageDraw, ImageFont, ImageEnhance
FR,REF,B,OUT=sys.argv[1:5]; W,H,FPS=1080,1920,30
CREAM=(246,241,234); INK=(56,46,39)
img=[Image.open(f'{FR}/{i:02d}.png').convert('RGB').resize((W,H),Image.LANCZOS) for i in range(1,11)]
fo=ImageFont.truetype(f'{B}/PlayfairDisplay-Regular.ttf',64)
def blank(): return Image.new('RGB',(W,H),CREAM)
def text(f,s,where,size=64,lines=None):
    f=f.copy(); d=ImageDraw.Draw(f); ft=ImageFont.truetype(f'{B}/PlayfairDisplay-Regular.ttf',size)
    rows=lines or [s]; y0={'top':int(H*0.13),'bottom':int(H*0.80),'mid':int(H*0.47)}[where]
    for k,r in enumerate(rows):
        w=d.textlength(r,font=ft); d.text(((W-w)/2,y0+k*int(size*1.15)),r,font=ft,fill=INK)
    return f
enc=subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(FPS),'-i','-','-i',REF,'-map','0:v','-map','1:a',
   '-vf','format=yuv420p','-c:v','libx264','-preset','medium','-crf','17','-c:a','aac','-b:a','192k','-movflags','+faststart',OUT],stdin=subprocess.PIPE)
count=[0]
def seg(t0,t1,fn):
    n0,n1=round(t0*FPS),round(t1*FPS)
    for k in range(n0,n1): enc.stdin.write(fn((k-n0)/FPS,(k/FPS)).tobytes()); count[0]+=1
# 0.0-0.5 "Hey" typed, letters stretching
seg(0.0,0.5,lambda t,T: text(blank(),"Hey"+"y"*int(t/0.08),'mid',72) if t>=0.07 else blank())
# 0.5-1.0 low hand waving side to side
def wave(t,T):
    f=blank(); dx=int(math.sin(t*22)*60); f.paste(img[0],(dx,0)); return f
seg(0.5,1.0,wave)
# 1.0-1.55 raised "stop" hand, small push
def stop(t,T):
    s=1+0.03*min(1,t/0.2); im=img[1].resize((int(W*s),int(H*s)),Image.LANCZOS); f=blank(); f.paste(im,((W-im.width)//2,(H-im.height)//2)); return f
seg(1.0,1.55,stop)
# 1.55-2.25 "Look at"
seg(1.55,2.25,lambda t,T: text(blank(),"Look at",'mid',72))
# bags: (start,end,image index,label position)
bags=[(2.25,2.85,2,'top'),(2.85,3.45,3,'bottom'),(3.45,4.25,4,'top'),(4.25,4.95,5,'bottom'),(4.95,5.55,6,'top'),(5.55,6.05,7,'bottom'),(6.05,6.75,8,'top')]
for a,b,i,p in bags: seg(a,b,lambda t,T,i=i,p=p: text(img[i],"This",p))
# 6.75-8.15 same bag, "Anddddd" typed growing into two lines
def andd(t,T):
    n=int(t/0.07); s=("And"+"d"*20)[:max(1,n)]
    lines=[s] if len(s)<=9 else [s[:9],s[9:]]
    return text(img[8],"",'bottom',lines=lines)
seg(6.75,8.15,andd)
# 8.15-8.75 last bag "This"
seg(8.15,8.75,lambda t,T: text(img[9],"This",'top'))
# 8.75-end: dimmed last frame with white SÄSK logo + site (their outro, our brand)
lg=Image.open(f'{B}/logo-white.png'); lg=lg.resize((420,int(420*lg.height/lg.width)),Image.LANCZOS)
def outro(t,T):
    f=ImageEnhance.Brightness(text(img[9],"This",'top')).enhance(0.32)
    a=min(1,t/0.25); L=lg.copy(); L.putalpha(L.getchannel('A').point(lambda v:int(v*a)))
    f.paste(L,((W-L.width)//2,int(H*0.43)),L); d=ImageDraw.Draw(f); ft=ImageFont.truetype(f'{B}/ReadexPro-400.ttf',34)
    s='shopwithsask.com'; d.text(((W-d.textlength(s,font=ft))/2,int(H*0.43)+L.height+40),s,font=ft,fill=(255,255,255))
    return f
dur=float(subprocess.run(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',REF],capture_output=True,text=True).stdout)
seg(8.75,dur,outro)
enc.stdin.close(); enc.wait(); print(count[0]/FPS)
