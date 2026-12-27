"""Собирает данные шара для сайта: python pack.py ПАПКА_РЕНДЕРА ПАПКА_MODELS — globe-avif.bin и globe-webp.bin"""

import io, json, os, struct, sys, numpy as np
from PIL import Image, ImageFilter

SRC, DST = sys.argv[1], sys.argv[2]
d = json.load(open(f'{SRC}/data.json'))
H = d['H']
box = lambda c: [round(v / H, 5) for v in c]
rgba = lambda n: Image.open(f'{SRC}/{n}.png').convert('RGBA')


def clean(im):
    """под прозрачным — цвет соседей: край без тёмной каймы после сжатия"""
    a = np.asarray(im, np.float32).copy()
    al = a[..., 3] / 255
    w = al.copy()
    c = a[..., :3] * al[..., None]
    for k in (1, 2, 4, 8, 16):
        cw = sum(np.roll(np.roll(w, x, 1), y, 0) for x in (-k, 0, k) for y in (-k, 0, k))
        cc = sum(np.roll(np.roll(c, x, 1), y, 0) for x in (-k, 0, k) for y in (-k, 0, k))
        m = w < 0.02
        c[m] = cc[m]
        w[m] = cw[m]
    q = np.where(w[..., None] > 0.001, c / np.maximum(w[..., None], 0.001), 0)
    a[..., :3] = np.where(al[..., None] > 0.98, a[..., :3], q)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


V = np.array(d['V'])
assert np.abs(V).max() < 1
mesh = np.round(V * 32767).astype('<i2').tobytes() + np.array(d['I'], '<u2').tobytes()
hm = np.array(d['hm']).reshape(d['N'], d['N'])[::-1]
h0, h1 = hm.min(), hm.max()
heights = np.round((hm - h0) / (h1 - h0) * 65535).astype('<u2').tobytes()
plate = Image.open(f'{SRC}/plate.png').convert('RGB')
mask = Image.open(f'{SRC}/mask.png').convert('RGBA').split()[3]
plate.putalpha(mask)
front = Image.open(f'{SRC}/front.png').convert('RGB')
front = front.resize((front.width // 2, front.height // 2), Image.LANCZOS)
table = Image.open(f'{SRC}/table.png').convert('RGB')
# фон — чистый градиент: всё, кроме места под шаром, чуть сглажено, иначе на тёмном видны полосы от сжатия
_a, _b = np.asarray(table, float), np.asarray(table.filter(ImageFilter.GaussianBlur(7)), float)
_y, _x = np.mgrid[0 : table.height, 0 : table.width]
_k = np.clip((np.hypot((_x - table.width / 2) / 210, (_y - table.height * 0.88) / 110) - 1) / 0.35, 0, 1)[..., None]
_n = np.random.default_rng(1).uniform(-0.5, 0.5, _a.shape)
table = Image.fromarray(np.clip(_a * (1 - _k) + _b * _k + _n, 0, 255).astype(np.uint8))
turns = sorted([t for t in d['turns'] if os.path.exists(f'{SRC}/f{t:+03d}.png')], key=lambda t: (abs(t), t))
foot = 1 - 2 * np.nonzero(np.asarray(mask).max(1) > 128)[0].max() / H
# f — углы, на которых шар бывает сам; far — видны только в движении пальцем, их можно сжать сильнее
for fmt, q in (('avif', dict(table=88, plate=74, front=50, f=58, far=50)), ('webp', dict(table=94, plate=88, front=70, f=80, far=72))):

    def enc(im, k):
        b = io.BytesIO()
        im.save(
            b,
            fmt.upper(),
            quality=q[k],
            **(dict(speed=3, subsampling='4:2:0' if k in ('f', 'far') else '4:4:4') if fmt == 'avif' else dict(method=6, alpha_quality=88)),
        )
        return b.getvalue()

    parts = [('mesh', mesh), ('heights', heights), ('table', enc(table, 'table')), ('plate', enc(plate, 'plate')), ('front', enc(front, 'front'))] + [
        (f'f{t}', enc(clean(rgba(f'f{t:+03d}')), 'f' if abs(t) <= 10 else 'far')) for t in turns
    ]
    off = 0
    idx = []
    for n, b in parts:
        idx.append([n, off, len(b)])
        off += len(b) + (-len(b)) % 4
    meta = dict(
        cam=dict(fov=round(d['fov'], 6), half=d['half'], el=round(d['el'], 6), ty=d['ty']),
        foot=round(float(foot), 4),
        tableAspect=table.width / table.height,
        plateBox=box(d['plate']),
        crop=box(d['crop']),
        mesh=[len(V), len(d['I'])],
        heights=[d['N'], d['R'], round(float(h0), 5), round(float(h1 - h0), 5)],
        lamp=d['lamp'],
        star=d['star'],
        bulbs=d['bulbs'],
        parts=idx,
    )
    j = json.dumps(meta, separators=(',', ':')).encode()
    j += b' ' * (-(len(j) + 8) % 4)
    out = b'HHG1' + struct.pack('<I', len(j)) + j + b''.join(b + b'\0' * (-len(b) % 4) for _, b in parts)
    open(f'{DST}/globe-{fmt}.bin', 'wb').write(out)
    print(fmt, round(len(out) / 1024), 'КБ:', {n: round(l / 1024, 1) for n, _, l in idx[:7]}, 'кадров', len(turns))
