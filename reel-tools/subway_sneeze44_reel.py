"""Subway "achoo" reel from 44 keyframes: 01 base, 7 sneezes x 6 keys (tickle, inhale, deep inhale, achoo, recover, reveal),
44 finale. Optical-flow in-betweens turn the keys into motion; achoo lands on the reference's sneeze hits; reveal is a
hard cut with a soft flash. Reference audio (music + sneeze SFX) is kept, plus its condensed-serif centre title.
Usage: python3 -I subway_sneeze44_reel.py FRAMES_DIR REFERENCE.mp4 BRAND_DIR OUT_PREFIX [TITLE]"""
import sys, subprocess, math
import numpy as np, cv2
from PIL import Image, ImageDraw, ImageFont, ImageEnhance, ImageFilter
FR, REF, B, OUT = sys.argv[1:5]; TITLE = sys.argv[5] if len(sys.argv) > 5 else 'FESTIVE FEVER'; AUDIO = sys.argv[6] if len(sys.argv) > 6 else REF; FPS = 30
src = [Image.open(f'{FR}/{i:02d}.png').convert('RGB').resize((1920, 1080), Image.LANCZOS) for i in range(1, 45)]
dur = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', REF], capture_output=True, text=True).stdout)

HITS = [2.2, 3.75, 5.15, 6.04, 6.9, 7.45, 7.96]     # sneeze sounds in the reference
TITLE_AT, OUTRO_AT = 8.5, 10.04                       # reference: title at ~8.5s, hard cut to end card at 10.04s
# keys: (time, frame index 0-based, how we get to the NEXT key: 'morph' | 'snap' | 'cut')
keys = [(0.0, 0, 'morph')]
prev_r, prev_h = 0.0, 0.0
for k, h in enumerate(HITS):
    gap = h - prev_h
    s = max(prev_r + min(0.35, 0.2 * gap), h - 1.3)
    post = min(0.2, 0.3 * gap)
    base = 1 + 6 * k
    keys += [(s, base, 'morph'),                      # a tickle
             (s + 0.42 * (h - s), base + 1, 'morph'), # b inhale
             (s + 0.75 * (h - s), base + 2, 'snap'),  # c deep inhale -> fast snap into achoo
             (h - 0.03, base + 3, 'morph'),           # d ACHOO on the hit
             (h + post * 0.35, base + 4, 'dissolve'),  # e recover -> soft dissolve into reveal
             (h + post, base + 5, 'morph')]           # f reveal (new jacket)
    prev_r, prev_h = h + post, h
keys.append((max(prev_r + 0.3, 8.3), 43, 'hold'))     # 44 finale smile
for (t0, _, _), (t1, _, _) in zip(keys, keys[1:]):
    assert t1 > t0, keys

# ---- optical-flow morph ----
SMALL = (960, 540)
gray = [cv2.cvtColor(np.array(im.resize(SMALL, Image.BILINEAR)), cv2.COLOR_RGB2GRAY) for im in src]
arr = [np.array(im).astype(np.float32) for im in src]
_flow = {}
def flow(i, j):
    if (i, j) not in _flow:
        f = cv2.calcOpticalFlowFarneback(gray[i], gray[j], None, 0.5, 4, 25, 4, 7, 1.5, 0)
        f = cv2.resize(f, (1920, 1080)) * 2.0
        _flow[(i, j)] = f
    return _flow[(i, j)]
gx, gy = np.meshgrid(np.arange(1920, dtype=np.float32), np.arange(1080, dtype=np.float32))
def morph(i, j, u):
    if u <= 0: return arr[i]
    if u >= 1: return arr[j]
    fij, fji = flow(i, j), flow(j, i)
    wi = cv2.remap(arr[i], gx - fij[..., 0] * u, gy - fij[..., 1] * u, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    wj = cv2.remap(arr[j], gx - fji[..., 0] * (1 - u), gy - fji[..., 1] * (1 - u), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    return wi * (1 - u) + wj * u

def ease(u): return u * u * (3 - 2 * u)

def picture(t):
    """float RGB 1920x1080 at time t: continuous motion through the keys (no stop-start holds)"""
    k = max(n for n, kk in enumerate(keys) if kk[0] <= t)
    t0, i, mode = keys[k]
    if k + 1 >= len(keys): return arr[i]
    t1, j, _ = keys[k + 1]
    u = (t - t0) / (t1 - t0)
    if mode == 'snap':                      # glide, then whip into the achoo over the last ~0.12s
        m = min(0.12, (t1 - t0) * 0.6)
        if t < t1 - m: return morph(i, j, 0.15 * (t - t0) / (t1 - t0 - m))
        return morph(i, j, 0.15 + 0.85 * ease((t - (t1 - m)) / m))
    if mode == 'dissolve':                  # recover -> new jacket: flow morph + crossfade
        return morph(i, j, ease(u))
    # ease only where a motion starts from or settles into stillness
    if i == 0 or (i - 1) % 6 == 5:        # base or a reveal (still) -> next movement
        return morph(i, j, ease(u))         # still pose -> start of a sneeze
    return morph(i, j, u)

def picture_mb(t):
    """3-sample temporal blend = natural motion blur"""
    return (picture(max(0, t - 1 / 90)) + picture(t) + picture(t + 1 / 90)) / 3

def fx(t):
    dx = dy = fl = pz = 0.0
    for h in HITS:
        u = t - h + 0.03
        if 0 <= u < 0.45:
            env = math.exp(-u * 7)
            dx += 0.005 * env * math.sin(u * 38 + h); dy += 0.0035 * env * math.cos(u * 45 + 2 * h); pz += 0.018 * env
    for _, idx, _ in keys:
        pass
    for k, h in enumerate(HITS):            # soft flash on the jacket reveal
        tr = [kk[0] for kk in keys if kk[1] == 5 + 6 * k][0]
        u = t - tr
        if 0 <= u < 0.25: fl = max(fl, 0.22 * math.sin(math.pi * u / 0.25))
    dx += 0.004 * math.sin(t * 1.3) + 0.002 * math.sin(t * 3.1 + 1)
    dy += 0.003 * math.sin(t * 1.7 + 2) + 0.0015 * math.sin(t * 2.9)
    return dx, dy, fl, pz

lg = Image.open(f'{B}/logo-white.png')
def title(f, a, win_w):
    # condensed high-contrast serif, white, centred over the window (reference style)
    W, H = f.size; size = int(win_w * 0.075)
    ft = ImageFont.truetype(f'{B}/PlayfairDisplay-Regular.ttf', size)
    tmp = Image.new('L', (int(size * len(TITLE) * 0.8), int(size * 1.4)), 0); d = ImageDraw.Draw(tmp)
    d.text((0, 0), TITLE, font=ft, fill=255); bb = tmp.getbbox(); tmp = tmp.crop(bb)
    tmp = tmp.resize((int(tmp.width * 0.74), tmp.height), Image.LANCZOS)   # condense
    x, y = (W - tmp.width) // 2, int(H / 2 - tmp.height * 0.9)
    out = f.convert('RGBA')
    sh = Image.new('RGBA', f.size, (0, 0, 0, 0)); sh.paste((0, 0, 0, 255), (x, y + 2), tmp.point(lambda v: int(v * 0.45 * a)))
    out.alpha_composite(sh.filter(ImageFilter.GaussianBlur(win_w * 0.004)))
    lay = Image.new('RGBA', f.size, (0, 0, 0, 0)); lay.paste((255, 255, 255, 255), (x, y), tmp.point(lambda v: int(v * a)))
    out.alpha_composite(lay); return out.convert('RGB')

def outro(f, win_w):
    W, H = f.size; f = ImageEnhance.Brightness(f).enhance(0.3); lw = int(win_w * 0.2)
    L = lg.resize((lw, int(lw * lg.height / lg.width)), Image.LANCZOS)
    y = int(H / 2 - L.height * 0.8); f.paste(L, ((W - L.width) // 2, y), L)
    d = ImageDraw.Draw(f); ft = ImageFont.truetype(f'{B}/ReadexPro-400.ttf', int(win_w * 0.024)); s = 'shopwithsask.com'
    d.text(((W - d.textlength(s, font=ft)) / 2, y + L.height + int(win_w * 0.025)), s, font=ft, fill=(255, 255, 255)); return f

def vertical(img):
    W, H = 1080, 1920; im = img.resize((W, int(W * img.height / img.width)), Image.LANCZOS); top = (H - im.height) // 2
    bt = im.crop((0, 0, W, max(8, int(im.height * 0.05)))); bb = im.crop((0, im.height - max(8, int(im.height * 0.05)), W, im.height))
    can = Image.new('RGB', (W, H)); can.paste(bt.resize((W, top), Image.BICUBIC), (0, 0)); can.paste(bb.resize((W, H - top - im.height), Image.BICUBIC), (0, top + im.height))
    a = np.array(can).astype(float); a = np.clip(a + np.random.default_rng(3).normal(0, 5, (H, 1, 1)), 0, 255)
    can = Image.fromarray(a.astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2)); can.paste(im, (0, top)); return can

def camera(img, dx, dy, z):
    W, H = img.size; s = 1.06 + z; cw, ch = W / s, H / s; cx, cy = W / 2 + dx * W, H / 2 + dy * W
    return img.transform((W, H), Image.EXTENT, (cx - cw / 2, cy - ch / 2, cx + cw / 2, cy + ch / 2), Image.BICUBIC)

def main():
    n = int(round(dur * FPS))
    outs = {}
    for mode, name, size in (('v', '-Reel-9x16.mp4', (1080, 1920)), ('h', '-16x9.mp4', (1920, 1080))):
        outs[mode] = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{size[0]}x{size[1]}', '-r', str(FPS), '-i', '-',
            '-i', AUDIO, '-map', '0:v', '-map', '1:a?', '-vf', 'format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-c:a', 'aac', '-b:a', '192k',
            '-movflags', '+faststart', OUT + name], stdin=subprocess.PIPE)
    for fi in range(n):
        t = fi / FPS
        pic = Image.fromarray(np.clip(picture_mb(min(t, OUTRO_AT - 1 / 60)), 0, 255).astype(np.uint8))
        fz = 0.03 * min(1, max(0, t - keys[-1][0]) / 3)
        dx, dy, fl, pz = fx(t)
        for mode in ('v', 'h'):
            base = vertical(pic) if mode == 'v' else pic
            f = camera(base, dx, dy, pz + fz)
            if fl > 0:
                f = Image.blend(f, Image.new('RGB', f.size, (255, 250, 240)), fl * 0.6)
            if t >= OUTRO_AT:
                f = outro(f, 1080 if mode == 'v' else 1920)
            elif t >= TITLE_AT:
                f = title(f, min(1, (t - TITLE_AT) / 0.12), 1080 if mode == 'v' else 1920)
            outs[mode].stdin.write(f.tobytes())
    for p in outs.values(): p.stdin.close(); p.wait()
    print('done', dur, [(round(a, 2), b + 1, c) for a, b, c in keys])

main()
