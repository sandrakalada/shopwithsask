"""Pinterest-paced product reel from one SDR source clip (1080x1920): still-pose shots of ~2.2s joined by cinetic seams
(blur-through, same-direction whip, soft light wipe), zoom-through into the cream end card. Warm film grade + grain.
Text: hook stack (blur-in) at the start, "color | key detail" stack (word build) near the end, on a soft dark pool.
Usage: python3 -I product_reel.py SOURCE.mp4 BRAND_DIR OUT.mp4 SPEC.json
SPEC: {"shots":[{"src":0.2,"zoom":[1.08,1.14],"cx":700,"cy":1000}, ...], "seams":["blur","whip","light","blur"],
       "hook":["Plaid,","BUT MAKE IT BOLD"], "detail":["Black plaid","RED FROG CLOSURES"], "detail_shot":4}"""
import sys, json, subprocess, math
import numpy as np, cv2
from PIL import Image, ImageDraw, ImageFont, ImageFilter
SRC, B, OUT, SPEC = sys.argv[1:5]; spec = json.load(open(SPEC))
W, H, FPS = 1080, 1920, 30
SHOT, SEAM, END = 2.2, 0.4, 2.6
shots = spec['shots']; seams = spec['seams'] + ['zoom']
n_sh = len(shots); T = n_sh * SHOT + END; NF = int(round(T * FPS))

class Reader:
    def __init__(self, t0):
        self.p = subprocess.Popen(['ffmpeg', '-v', 'error', '-ss', str(t0), '-i', SRC, '-t', str(SHOT + SEAM + 0.2), '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                                   '-vf', f'scale={W}:{H}', '-'], stdout=subprocess.PIPE)
        self.i, self.last = -1, None
    def get(self, k):
        while self.i < k:
            b = self.p.stdout.read(W * H * 3)
            if len(b) < W * H * 3: break
            self.last = np.frombuffer(b, np.uint8).reshape(H, W, 3); self.i += 1
        return self.last
readers = {}

def shot_frame(s, t_local):
    """frame of shot s at local time t_local (can be negative = pre-roll into the seam)"""
    sp = shots[s]
    if s not in readers: readers[s] = Reader(max(0, sp['src'] - SEAM / 2))
    k = int(round((t_local + SEAM / 2) * FPS))
    img = readers[s].get(max(0, k)).astype(np.float32)
    u = min(1, max(0, (t_local + SEAM / 2) / (SHOT + SEAM)))
    z0, z1 = sp.get('zoom', [1.0, 1.06]); z = z0 + (z1 - z0) * (u * u * (3 - 2 * u))
    cx, cy = sp.get('cx', W / 2), sp.get('cy', H / 2)
    cx += (sp.get('cx1', cx) - cx) * u; cy += (sp.get('cy1', cy) - cy) * u   # optional pan to follow the subject
    cw, ch = W / z, H / z
    x0 = min(max(cx - cw / 2, 0), W - cw); y0 = min(max(cy - ch / 2, 0), H - ch)
    M = np.float32([[z, 0, -x0 * z], [0, z, -y0 * z]])
    return cv2.warpAffine(img, M, (W, H), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT)

def grade(img):
    x = img / 255.0
    x = np.clip((x - 0.5) * 1.08 + 0.5 + 0.015, 0, 1)                 # gentle contrast, slight lift
    x = x * np.float32([1.05, 1.0, 0.9]) + np.float32([0.012, 0.006, 0])  # warm
    l = x.mean(axis=2, keepdims=True); x = l + (x - l) * 0.93           # soft desat
    x = 1 - (1 - np.clip(x, 0, 1)) * 0.97                               # milky blacks (film)
    return np.clip(x * 255, 0, 255)

rng = np.random.default_rng(7)
grain_bank = [cv2.GaussianBlur(rng.normal(0, 7, (H, W)).astype(np.float32), (0, 0), 0.8) for _ in range(6)]

def end_card(a_scale):
    can = Image.new('RGB', (W, H), (246, 241, 234))
    lg = Image.open(f'{B}/logo-black.png').convert('RGBA'); lw = int(W * 0.46); lg = lg.resize((lw, int(lw * lg.height / lg.width)), Image.LANCZOS)
    can.paste(lg, ((W - lw) // 2, int(H * 0.40)), lg)
    d = ImageDraw.Draw(can); ft = ImageFont.truetype(f'{B}/ReadexPro-400.ttf', int(W * 0.028)); s = 'STYLE WITHOUT LIMITS'; sp = W * 0.012
    tw = sum(d.textlength(c, font=ft) for c in s) + sp * (len(s) - 1); x = (W - tw) / 2; y = H * 0.40 + lg.height + H * 0.03
    for c in s: d.text((x, y), c, font=ft, fill=(20, 20, 20)); x += d.textlength(c, font=ft) + sp
    ft2 = ImageFont.truetype(f'{B}/ReadexPro-400.ttf', int(W * 0.03)); u = 'shopwithsask.com'
    d.text(((W - d.textlength(u, font=ft2)) / 2, H * 0.80), u, font=ft2, fill=(60, 52, 46))
    a = np.array(can).astype(np.float32)
    if a_scale != 1:
        M = cv2.getRotationMatrix2D((W / 2, H / 2), 0, a_scale); a = cv2.warpAffine(a, M, (W, H), borderMode=cv2.BORDER_REPLICATE)
    return a

# ---------- text ----------
SERIF = f'{B}/PlayfairDisplay-BoldItalic.ttf'; SANS = f'{B}/Montserrat-ExtraBold.ttf'
def stack_layers(lines):
    """two-line stack: serif italic over heavy sans, each line its own RGBA layer + its word boxes"""
    out = []; fs = [ImageFont.truetype(SERIF, int(W * 0.105)), ImageFont.truetype(SANS, int(W * 0.062))]
    y = H * 0.44
    for li, (txt, ft) in enumerate(zip(lines, fs)):
        d = ImageDraw.Draw(Image.new('L', (1, 1)))
        while d.textlength(txt, font=ft) > W * 0.86: ft = ImageFont.truetype(ft.path, int(ft.size * 0.94))
        words = txt.split(' '); spw = d.textlength(' ', font=ft); tot = d.textlength(txt, font=ft); x = (W - tot) / 2
        bb = d.textbbox((0, 0), txt, font=ft); lh = bb[3]
        wl = []
        for w in words:
            L = Image.new('L', (W, H), 0); ImageDraw.Draw(L).text((x, y), w, font=ft, fill=255); wl.append(np.array(L).astype(np.float32) / 255)
            x += d.textlength(w, font=ft) + spw
        out.append(wl); y += lh + H * 0.012
    return out
pool = np.zeros((H, W), np.float32)
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
pool = np.exp(-(((xx - W / 2) / (W * 0.55)) ** 2 + ((yy - H * 0.49) / (H * 0.12)) ** 2)) * 0.42

def put_text(img, layers, t, t_in, t_out, voice):
    if not (t_in <= t < t_out): return img
    a_out = min(1, (t_out - t) / 0.25)
    pa = min(1, (t - t_in) / 0.3) * a_out
    img = img * (1 - pool[..., None] * pa)
    for li, wl in enumerate(layers):
        for wi, m in enumerate(wl):
            if voice == 'blur':                      # blur-in per line
                u = min(1, max(0, (t - t_in - 0.12 * li) / 0.45)); r = (1 - u) * 18
                mm = cv2.GaussianBlur(m, (0, 0), r) if r > 0.5 else m; a = u
            else:                                    # word-by-word build with a small rise
                d0 = t_in + 0.18 * (li * 2 + wi); u = min(1, max(0, (t - d0) / 0.22))
                sh = int((1 - u) * 22); mm = np.roll(m, sh, axis=0) if sh else m; a = u * u * (3 - 2 * u)
            a *= a_out
            img = img * (1 - (mm * a)[..., None]) + 255 * (mm * a)[..., None] * np.float32([1, 0.985, 0.96])
    return img

hook = stack_layers(spec['hook']); detail = stack_layers(spec['detail']); DS = spec.get('detail_shot', n_sh - 1)

def light_band(u):
    x = (u * 1.6 - 0.3) * W
    band = np.exp(-(((xx - x - (yy - H / 2) * 0.25) / (W * 0.16)) ** 2))
    return band

def frame(t):
    s = min(n_sh, int(t // SHOT)); tl = t - s * SHOT
    # which seam are we in? boundary b between s-1 and s (or into end card)
    for b in range(1, n_sh + 1):
        bt = b * SHOT
        if abs(t - bt) < SEAM / 2:
            u = (t - (bt - SEAM / 2)) / SEAM; kind = seams[b - 1]
            A = grade(shot_frame(b - 1, t - (b - 1) * SHOT))
            if kind == 'zoom':
                z = 1 + 0.9 * u ** 2; M = cv2.getRotationMatrix2D((W / 2, H * 0.47), 0, z); A = cv2.warpAffine(A, M, (W, H), borderMode=cv2.BORDER_REFLECT)
                A = cv2.GaussianBlur(A, (0, 0), 1 + 22 * u)
                E = end_card(1.12 - 0.12 * u); k = max(0, min(1, (u - 0.35) / 0.5))
                return A * (1 - k) + E * k
            Bf = grade(shot_frame(b, t - b * SHOT))
            if kind == 'blur':
                r = 26 * (1 - abs(2 * u - 1)); X = A if u < 0.5 else Bf
                return cv2.GaussianBlur(X, (0, 0), r + 0.01) if r > 0.5 else X
            if kind == 'whip':
                e = u * u * (3 - 2 * u); off = int(e * W)
                comb = np.concatenate([A, Bf], axis=1)            # both slide left: A exits, B enters from the right
                win = comb[:, off: off + W]
                k = int(1 + 120 * math.sin(math.pi * u))
                return cv2.blur(win, (k, 1))
            if kind == 'light':
                band = light_band(u)[..., None]; k = min(1, max(0, (u - 0.44) / 0.12))
                X = A * (1 - k) + Bf * k
                return np.clip(X * (1 - band * 0.25 * math.sin(math.pi * u)) + band * 95 * math.sin(math.pi * u), 0, 255)
    if s >= n_sh:
        E = end_card(1.0)
        return E
    return grade(shot_frame(s, tl))

enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
                        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-shortest', '-vf', 'format=yuv420p', '-c:v', 'libx264', '-preset', 'medium',
                        '-crf', '17', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', OUT], stdin=subprocess.PIPE)
for fi in range(NF):
    t = fi / FPS; img = frame(t)
    img = put_text(img, hook, t, 0.25, SHOT - 0.15, 'blur')
    img = put_text(img, detail, t, DS * SHOT + 0.2, (DS + 1) * SHOT - 0.1, 'build')
    if t < n_sh * SHOT: img = img + grain_bank[fi % 6][..., None]
    enc.stdin.write(np.clip(img, 0, 255).astype(np.uint8).tobytes())
enc.stdin.close(); enc.wait(); print('done', T)
