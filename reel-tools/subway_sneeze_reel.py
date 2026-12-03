"""Subway "achoo" reel: 23 frames (01 base, 7 x [inhale, achoo, result], 23 finale) cut on the reference's sneeze hits,
with flash + camera shake + motion blur on every sneeze and a slow handheld drift so it plays like footage.
Usage: python3 -I subway_sneeze_reel.py FRAMES_DIR REFERENCE.mp4 BRAND_DIR OUT_PREFIX"""
import sys, subprocess, math
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageEnhance, ImageFilter
FR, REF, B, OUT = sys.argv[1:5]; FPS = 30
src = [Image.open(f'{FR}/{i:02d}.png').convert('RGB') for i in range(1, 24)]
dur = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', REF], capture_output=True, text=True).stdout)

HITS = [2.2, 3.8, 5.1, 6.0, 6.88, 7.38, 7.9]   # sneeze peaks in the reference audio
FINALE, TITLE_AT, OUTRO_AT = 8.3, 8.8, 10.35
# build (start_time, frame_index) list
tl = [(0.0, 0)]
prev_res = 0.0
for b, h in enumerate(HITS):
    start = max(prev_res + 0.22, h - 0.55)      # previous result holds at least 0.22s
    if h - 0.04 - start >= 0.1:                  # skip the inhale frame on the quickest sneezes
        tl.append((start, 1 + 3 * b))
    tl += [(h - 0.04, 2 + 3 * b), (h + 0.18, 3 + 3 * b)]
    prev_res = h + 0.18
tl.append((FINALE, 22))

def frame_at(t):
    return max((s, i) for s, i in tl if s <= t)[1]

def shake(t):
    """camera offset (dx, dy in fraction of width), flash amount, punch zoom"""
    dx = dy = fl = pz = 0.0
    for h in HITS:
        u = t - h + 0.04
        if 0 <= u < 0.45:
            env = math.exp(-u * 9)
            dx += 0.014 * env * math.sin(u * 70 + h)
            dy += 0.010 * env * math.cos(u * 83 + 2 * h)
            pz += 0.035 * env
        if 0 <= u < 0.16:
            fl = max(fl, 0.55 * (1 - u / 0.16) ** 2)
    # slow handheld drift
    dx += 0.004 * math.sin(t * 1.3) + 0.002 * math.sin(t * 3.1 + 1)
    dy += 0.003 * math.sin(t * 1.7 + 2) + 0.0015 * math.sin(t * 2.9)
    return dx, dy, fl, pz

lg = Image.open(f'{B}/logo-white.png')

def title(f, a):
    W, H = f.size; ft = ImageFont.truetype(f'{B}/PlayfairDisplay-Regular.ttf', int(min(W, H * 1.78) * 0.062)); s = 'STYLE WITHOUT LIMITS'
    lay = Image.new('RGBA', f.size, (0, 0, 0, 0)); d = ImageDraw.Draw(lay); w = d.textlength(s, font=ft)
    if w > W * 0.9:
        ft = ImageFont.truetype(f'{B}/PlayfairDisplay-Regular.ttf', int(ft.size * W * 0.9 / w)); w = d.textlength(s, font=ft)
    y = H * 0.47
    sh = Image.new('RGBA', f.size, (0, 0, 0, 0)); ds = ImageDraw.Draw(sh); ds.text(((W - w) / 2, y), s, font=ft, fill=(0, 0, 0, int(150 * a)))
    sh = sh.filter(ImageFilter.GaussianBlur(W * 0.008)); d.text(((W - w) / 2, y), s, font=ft, fill=(255, 255, 255, int(255 * a)))
    out = f.convert('RGBA'); out.alpha_composite(sh); out.alpha_composite(lay); return out.convert('RGB')

def outro(f, a):
    W, H = f.size; f = ImageEnhance.Brightness(f).enhance(1 - 0.68 * a); lw = int(min(W, H * 1.78) * 0.22)
    L = lg.resize((lw, int(lw * lg.height / lg.width)), Image.LANCZOS)
    L.putalpha(L.getchannel('A').point(lambda v: int(v * a))); f.paste(L, ((W - L.width) // 2, int(H * 0.40)), L)
    d = ImageDraw.Draw(f); ft = ImageFont.truetype(f'{B}/ReadexPro-400.ttf', int(min(W, H * 1.78) * 0.026)); s = 'shopwithsask.com'
    d.text(((W - d.textlength(s, font=ft)) / 2, int(H * 0.40) + L.height + int(H * 0.03)), s, font=ft, fill=(255, 255, 255, int(255 * a))); return f

def vertical(img):
    W, H = 1080, 1920; im = img.resize((W, int(W * img.height / img.width)), Image.LANCZOS); top = (H - im.height) // 2
    bt = im.crop((0, 0, W, max(8, int(im.height * 0.05)))); bb = im.crop((0, im.height - max(8, int(im.height * 0.05)), W, im.height))
    can = Image.new('RGB', (W, H)); can.paste(bt.resize((W, top), Image.BICUBIC), (0, 0)); can.paste(bb.resize((W, H - top - im.height), Image.BICUBIC), (0, top + im.height))
    a = np.array(can).astype(float); a = np.clip(a + np.random.default_rng(3).normal(0, 5, (H, 1, 1)), 0, 255)
    can = Image.fromarray(a.astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2)); can.paste(im, (0, top)); return can

def camera(img, dx, dy, z):
    W, H = img.size; s = 1.06 + z          # base overscan hides edges during shake
    cw, ch = W / s, H / s
    cx, cy = W / 2 + dx * W, H / 2 + dy * W
    box = (cx - cw / 2, cy - ch / 2, cx + cw / 2, cy + ch / 2)
    return img.transform((W, H), Image.EXTENT, box, Image.BICUBIC)

def render(mode, out):
    frames = [vertical(s) for s in src] if mode == 'v' else [s.resize((1920, 1080), Image.LANCZOS) for s in src]
    W, H = frames[0].size
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-', '-i', REF,
        '-map', '0:v', '-map', '1:a?', '-vf', 'format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-c:a', 'aac', '-b:a', '192k',
        '-movflags', '+faststart', out], stdin=subprocess.PIPE)
    for k in range(int(round(dur * FPS))):
        t = k / FPS; base = frames[frame_at(t)]
        # finale: gentle push-in
        fz = 0.03 * min(1, max(0, t - FINALE) / 3)
        dx, dy, fl, pz = shake(t)
        f = camera(base, dx, dy, pz + fz)
        # motion blur: blend sub-frame samples when the camera moves fast
        dx2, dy2, _, pz2 = shake(t - 1 / 60)
        if abs(dx - dx2) + abs(dy - dy2) > 0.0015:
            f = Image.blend(f, camera(base, (dx + dx2) / 2, (dy + dy2) / 2, (pz + pz2) / 2 + fz), 0.5)
            f = Image.blend(f, camera(base, dx2, dy2, pz2 + fz), 0.33)
        if fl > 0:
            f = Image.blend(f, Image.new('RGB', f.size, (255, 250, 240)), fl * 0.6)
            f = ImageEnhance.Brightness(f).enhance(1 + fl * 0.3)
        oa = min(1, max(0, t - OUTRO_AT) / 0.3)
        if t >= TITLE_AT and oa < 1: f = title(f, min(1, (t - TITLE_AT) / 0.15) * (1 - oa))
        if t >= OUTRO_AT: f = outro(f, min(1, (t - OUTRO_AT) / 0.4))
        enc.stdin.write(f.tobytes())
    enc.stdin.close(); enc.wait()

render('v', OUT + '-Reel-9x16.mp4'); render('h', OUT + '-16x9.mp4'); print('done', dur, tl)
