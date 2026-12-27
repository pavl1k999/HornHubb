"""Высокие кожаные кеды в духе баскетбольных 1985 года, полностью чёрные. Форма — формулами: колодка, накладки, строчка,
перфорация, шнурки, язычок, подошва-«чаша». Логотипов нет. Оси: X — наружу, Y — от пятки (0) к носку (L), Z — вверх, метры."""

import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.spatial import cKDTree

L = 0.325


def pc(x, y):
    f = PchipInterpolator(np.array(x, float), np.array(y, float), axis=0)
    return lambda t: f(np.clip(t, x[0], x[-1]))


def ss(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# ── след подошвы ──
WL = pc(np.array([0, 0.10, 0.25, 0.42, 0.60, 0.74, 0.86, 1]) * L, [0.0405, 0.0425, 0.0440, 0.0470, 0.0575, 0.0610, 0.0560, 0.0480])
WM = pc(np.array([0, 0.10, 0.25, 0.42, 0.60, 0.74, 0.86, 1]) * L, [0.0405, 0.0425, 0.0410, 0.0390, 0.0480, 0.0560, 0.0555, 0.0480])


def capf(y, rh=0.046, rt=0.075):
    c = np.ones_like(y)
    h = y < rh
    c[h] = np.sqrt(np.clip(1 - ((rh - y[h]) / rh) ** 2, 0, 1))
    t = y > L - rt
    c[t] = np.clip(1 - ((y[t] - (L - rt)) / rt) ** 2.25, 0, 1) ** (1 / 2.25)
    return c


def xc(y):
    return 0.004 * np.sin(np.pi * y / L) - 0.010 * (y / L) ** 3  # ось стопы чуть загнута внутрь


def outline(side, off=0.0, n=600):
    """контур от середины пятки к середине носка: точки по длине дуги"""
    a = np.linspace(0, np.pi, 4000)
    y = L * (1 - np.cos(a)) / 2
    x = xc(y) + side * (WL(y) if side > 0 else WM(y)) * capf(y)
    p = np.stack([x, y], 1)
    d = np.gradient(p, axis=0)
    nrm = np.stack([d[:, 1], -d[:, 0]], 1) * side
    nrm /= np.linalg.norm(nrm, axis=1)[:, None] + 1e-12
    p = p + nrm * off
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
    u = np.linspace(0, s[-1], n)
    return np.stack([np.interp(u, s, p[:, k]) for k in (0, 1)], 1), np.stack([np.interp(u, s, nrm[:, k]) for k in (0, 1)], 1)


def spring(y):
    return 0.013 * ss(0.66 * L, 1.02 * L, y) ** 1.3 + 0.003 * ss(0.10 * L, 0, y)  # носок и пятка чуть приподняты


def ztop(y):
    return pc(np.array([0, 0.3, 0.55, 0.8, 1]) * L, [0.0345, 0.0315, 0.0285, 0.0275, 0.0275])(y) + spring(y)  # верх подошвы


# ── верх: от края подошвы до горловины / осевой линии ──
# ключи: y у подошвы → точка верхнего края (x — модуль, y, z)
KEY = np.array(
    [  # y_осн      x       y      z
        [0.000 * L, 0.0000, 0.0200, 0.1630],
        [0.050 * L, 0.0200, 0.0225, 0.1625],
        [0.150 * L, 0.0345, 0.0420, 0.1590],
        [0.260 * L, 0.0350, 0.0680, 0.1620],
        [0.345 * L, 0.0285, 0.0930, 0.1770],
        [0.375 * L, 0.0262, 0.1010, 0.1765],
        [0.460 * L, 0.0225, 0.1330, 0.1420],
        [0.560 * L, 0.0180, 0.1720, 0.1090],
        [0.635 * L, 0.0135, 0.2020, 0.0890],
        [0.665 * L, 0.0000, 0.2110, 0.0865],
        [0.760 * L, 0.0000, 0.2420, 0.0795],
        [0.860 * L, 0.0000, 0.2730, 0.0735],
        [0.940 * L, 0.0000, 0.2960, 0.0660],
        [1.00 * L, 0.0000, 0.3110, 0.0560],
    ]
)


def upper_half(side, nu=560, nv=210):
    B2, nr = outline(side, -0.0035, nu)
    yb = B2[:, 1]
    ar = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(B2, axis=0), axis=1))])
    ks = np.interp(KEY[:, 0], yb, ar)
    ks[-1] = ar[-1]
    f = pc(ks, KEY[:, 1:])
    T = f(ar)
    T = np.stack([side * T[:, 0] + xc(T[:, 1]) * 0.8, T[:, 1], T[:, 2]], 1)
    B = np.stack([B2[:, 0], yb, ztop(yb) - 0.003], 1)
    H = T[:, 2] - B[:, 2]
    w = ss(0.40 * L, 0.665 * L, yb)[:, None]  # 0 — голенище, 1 — закрытый носок
    out = np.stack([nr[:, 0], nr[:, 1], 0 * yb], 1)
    up = np.array([0, 0, 1.0])
    hx = np.abs(B[:, 0] - T[:, 0])
    P1 = B + up * (H * (0.50 * (1 - w[:, 0]) + 0.86 * w[:, 0]))[:, None] + out * (0.0075 * (1 - w) + 0.0050 * w)
    shaft = T - up * (H * 0.42)[:, None] + out * 0.0035
    toe = T + np.stack([side * hx * 0.70, (yb - T[:, 1]) * 0.70, -0.0030 * np.ones_like(yb)], 1)
    P2 = shaft * (1 - w) + toe * w
    v = np.linspace(0, 1, nv)[None, :, None]
    S = (1 - v) ** 3 * B[:, None] + 3 * (1 - v) ** 2 * v * P1[:, None] + 3 * (1 - v) * v**2 * P2[:, None] + v**3 * T[:, None]
    # пятка: внизу круглая, над задником чуть вдавлена, у края снова наружу
    hb = np.clip(1 - np.arange(nu) / (nu * 0.16), 0, 1)[:, None] ** 1.5
    vv = v[0, :, 0][None]
    dy = hb * (-0.0045 * np.exp(-(((vv - 0.24) / 0.17) ** 2)) + 0.0065 * np.exp(-(((vv - 0.66) / 0.16) ** 2)) - 0.003 * ss(0.82, 1, vv))
    S[..., 1] += dy
    return S


def normals(S):
    du = np.roll(S, -1, 0) - np.roll(S, 1, 0)
    dv = np.gradient(S, axis=1)
    n = np.cross(du, dv)
    return n / (np.linalg.norm(n, axis=2, keepdims=True) + 1e-12)


def cat(pts, n=18, closed=True):
    p = np.array(pts, float)
    q = np.vstack([p[-1], p, p[:2]]) if closed else np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    out = []
    for i in range(1, len(q) - 2):
        for t in np.linspace(0, 1, n, endpoint=False):
            a, b, c, d = q[i - 1], q[i], q[i + 1], q[i + 2]
            out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t**3))
    return np.array(out)


def sdpoly(Q, poly):
    """расстояние со знаком до многоугольника (внутри > 0)"""
    a = poly
    b = np.roll(poly, -1, 0)
    d2 = np.full(len(Q), 1e9)
    ins = np.zeros(len(Q), bool)
    for i in range(len(a)):
        e = b[i] - a[i]
        w = Q - a[i]
        t = np.clip(w @ e / (e @ e + 1e-15), 0, 1)
        d2 = np.minimum(d2, ((w - t[:, None] * e) ** 2).sum(1))
        c = (a[i, 1] > Q[:, 1]) != (b[i, 1] > Q[:, 1])
        ins ^= c & (Q[:, 0] < (b[i, 0] - a[i, 0]) * (Q[:, 1] - a[i, 1]) / (b[i, 1] - a[i, 1] + 1e-15) + a[i, 0])
    return np.sqrt(d2) * np.where(ins, 1, -1)


# накладки в боковой проекции (доли длины)
MUD = [
    (0.44, 0.02),
    (0.485, 0.085),
    (0.520, 0.135),
    (0.560, 0.178),
    (0.605, 0.212),
    (0.655, 0.226),
    (0.715, 0.214),
    (0.790, 0.192),
    (0.865, 0.173),
    (0.935, 0.160),
    (1.03, 0.150),
    (1.12, 0.10),
    (1.10, -0.05),
    (0.60, -0.05),
]
HEEL = [
    (-0.12, -0.05),
    (0.24, -0.05),
    (0.300, 0.085),
    (0.288, 0.125),
    (0.262, 0.170),
    (0.222, 0.212),
    (0.172, 0.246),
    (0.115, 0.268),
    (0.05, 0.280),
    (-0.12, 0.284),
]
ANKLE = [(-0.12, 0.345), (0.04, 0.342), (0.13, 0.338), (0.22, 0.336), (0.31, 0.338), (0.40, 0.345), (0.52, 0.36), (0.52, 0.75), (-0.12, 0.75)]
COLLAR = [(-0.12, 0.432), (0.05, 0.430), (0.14, 0.424), (0.22, 0.424), (0.30, 0.438), (0.345, 0.470), (0.38, 0.53), (0.40, 0.75), (-0.12, 0.75)]
TH = 0.0016


def build(side_flip=1, nu=560, nv=210):
    """возвращает список деталей: (имя, вершины, грани, материал на вершину)"""
    parts = []
    lat, med = upper_half(1, nu, nv), upper_half(-1, nu, nv)
    S = np.concatenate([lat, med[::-1][1:-1]], 0)  # пятка → наружу → носок → внутрь → пятка
    N = normals(S)
    flat = S.reshape(-1, 3)
    Q = flat[:, 1:] / L
    U, V = S.shape[:2]
    if (N[U // 8, V // 2] @ np.array([1, 0, 0])) < 0:
        N = -N
    top = S[:, -1]
    dt = np.linalg.norm(S - top[:, None], axis=2).ravel() if 0 else None
    arc = np.concatenate([np.zeros((U, 1)), np.cumsum(np.linalg.norm(np.diff(S, axis=1), axis=2), 1)], 1)
    toTop = (arc[:, -1:] - arc).ravel()
    yb = np.repeat(S[:, 0, 1], V)
    regs = {}
    regs['mud'] = sdpoly(Q, cat(MUD)) * L
    regs['heel'] = sdpoly(Q, cat(HEEL)) * L
    regs['ankle'] = sdpoly(Q, cat(ANKLE)) * L
    regs['collar'] = sdpoly(Q, cat(COLLAR)) * L
    ey = np.minimum(0.0175 + 0.010 * ss(0.46 * L, 0.36 * L, yb) - toTop, np.minimum((yb - 0.335 * L) * 0.8, (0.70 * L - yb) * 0.55))
    regs['eye'] = ey
    # накладка вокруг горловины спереди закруглена
    bk = 0.0105 - np.abs(flat[:, 0] - 0.0)
    regs['back'] = np.where(flat[:, 1] < 0.05, np.minimum(bk, (Q[:, 1] - 0.27) * L), -1)
    h = np.zeros(len(flat))
    mat = np.zeros(len(flat), int)
    stitch = np.zeros(len(flat))
    edge = 0.0007
    order = [('ankle', 1), ('heel', 2), ('back', 2), ('collar', 3), ('mud', 2), ('eye', 2)]
    along = np.repeat(np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(S[:, V // 3], axis=0), axis=1))]), V)
    for k, m in order:
        d = regs[k]
        w = ss(-edge, edge, d)
        t = TH * (1.25 if k in ('mud', 'heel') else 1.0)
        h = np.maximum(h, 0) + t * w * (1 - 0.35 * ss(0, TH, h))
        mat = np.where(d > 0, m, mat)
        # строчка вдоль края: одна или две линии стежков
        for off in (0.0026, 0.0050) if k in ('mud', 'heel', 'eye') else (0.0026,):
            line = np.exp(-(((d - off) / 0.00055) ** 2))
            dash = ss(0.12, 0.30, np.abs(((along * 1.0 + flat[:, 2] * 1.0) / 0.0034) % 1 - 0.5))
            stitch = np.maximum(
                np.where(d > 0, line * (1 - 0.0 * dash), 0) * np.where(np.abs(((along + flat[:, 2]) / 0.0034) % 1 - 0.5) < 0.36, 1, 0.15),
                stitch * np.where(d > -edge, 0, 1),
            )
        h -= 0.00035 * np.exp(-(((d - 0.0038) / 0.0016) ** 2)) * (d > 0)  # кожа у строчки чуть утянута
    h += stitch * 0.00055
    # мягкие заломы кожи: у щиколотки и на сгибе носка
    y, z = flat[:, 1] / L, flat[:, 2] / L
    crease = np.exp(-(((y - 0.635) / 0.035) ** 2)) * ss(0.13, 0.2, z)
    h += -0.0009 * crease * (np.sin((y * 1.0 - z * 0.25) * 150) * 0.5 + 0.5)
    h += 0.0009 * np.sin(y * 23 + z * 17) * np.exp(-(((z - 0.31) / 0.05) ** 2)) * (y < 0.5)
    # пухлый край голенища
    pad = ss(0.030, 0.004, toTop) * ss(0.40 * L, 0.30 * L, yb)
    h += 0.0040 * np.sin(np.pi * np.clip(1 - toTop / 0.034, 0, 1)) * ss(0.42 * L, 0.30 * L, yb)
    # перфорация носка: ряды, сходящиеся к носку
    holes = [
        (sx * (j + (0.5 if r % 2 else 0)) * 0.0072 * (1 - r * 0.045), 0.735 * L + r * 0.0085 + (j * 0.0012))
        for r in range(6)
        for j in range(0, 4 - (r > 3))
        for sx in (-1, 1)
        if not (j == 0 and sx < 0 and r % 2 == 0)
    ]
    tr = cKDTree(np.array(holes) + np.array([[xc(0.8 * L), 0]]))
    dd, _ = tr.query(flat[:, :2])
    hole = ss(0.0016, 0.0010, dd) * (regs['mud'] < 0) * (y > 0.7)
    h -= 0.0016 * hole
    mat = np.where(hole > 0.5, 6, mat)
    mat = np.where((stitch > 0.5) & (hole < 0.5), 5, mat)
    P = flat + N.reshape(-1, 3) * h[:, None]
    F = lambda a, b, off=0, wrap=False: [
        [off + i * b + j, off + ((i + 1) % a if wrap else i + 1) * b + j, off + ((i + 1) % a if wrap else i + 1) * b + j + 1, off + i * b + j + 1]
        for i in range(a if wrap else a - 1)
        for j in range(b - 1)
    ]
    parts.append(('upper', P, F(U, V, wrap=True), mat))
    # край голенища: валик внутрь и подкладка вниз
    PT = P.reshape(U, V, 3)[:, -1]
    m = np.nonzero((S[:, 0, 1] < 0.665 * L))[0]
    m = np.concatenate([m[m > U // 2], m[m <= U // 2]])  # от внутренней стороны через пятку к наружной
    rim = PT[m]
    cen = np.stack([0 * rim[:, 0], np.full(len(rim), 0.062), rim[:, 2]], 1)
    wy = ss(0.42 * L, 0.33 * L, S[m, 0, 1])[:, None]
    inn = np.stack([-rim[:, 0], (0.070 - rim[:, 1]) * wy[:, 0], 0 * rim[:, 0]], 1)
    inn /= np.linalg.norm(inn, axis=1)[:, None] + 1e-9
    r = 0.0055 * wy + 0.0016 * (1 - wy)
    rows = [rim + inn * r * (1 - np.cos(a)) + np.array([0, 0, 1]) * r * np.sin(a) for a in np.linspace(0, np.pi, 9)]
    for q in np.linspace(0.12, 1, 7):
        rows.append(rows[8] + inn * 0.003 * q + np.array([0, 0, -1]) * (0.050 * wy + 0.006) * q)
    R = np.stack(rows, 1)
    parts.append(('lining', R.reshape(-1, 3), F(R.shape[0], R.shape[1]), np.full(R.shape[0] * R.shape[1], 4)))
    # язычок
    tv = np.linspace(0, 1, 60)
    path = pc([0, 0.25, 0.5, 0.75, 0.9, 1], [(0.206, 0.0800), (0.176, 0.1030), (0.142, 0.1320), (0.108, 0.1640), (0.090, 0.1880), (0.0835, 0.2010)])(
        tv
    )
    wd = pc([0, 0.5, 0.85, 1], [0.021, 0.026, 0.031, 0.029])(tv)
    tu = np.linspace(-1, 1, 36)
    d = np.gradient(path, axis=0)
    d /= np.linalg.norm(d, axis=1)[:, None]
    nn = np.stack([-d[:, 1] * -1, d[:, 0] * -1], 1)
    nn = np.where((nn[:, 1:] < 0), -nn, nn)
    th = 0.0045 * np.sqrt(np.clip(1 - np.abs(tu) ** 6, 0, 1))
    bow = 0.010 * (1 - tu**2)
    capv = np.sqrt(np.clip(1 - np.clip((tv - 0.955) / 0.045, 0, 1) ** 2, 0, 1))

    def tong(sg):
        o = bow[None] - 0.012 + sg * th[None] * capv[:, None]
        return np.stack([np.broadcast_to(tu[None] * wd[:, None], o.shape), path[:, :1] + nn[:, :1] * o, path[:, 1:] + nn[:, 1:] * o], 2)

    A, Bt = tong(1), tong(-1)
    ring = np.concatenate([A, Bt[:, ::-1]], 1)
    parts.append(
        (
            'tongue',
            ring.reshape(-1, 3),
            F(ring.shape[1], ring.shape[0], wrap=False)
            if 0
            else [
                [
                    i * ring.shape[1] + j,
                    i * ring.shape[1] + (j + 1) % ring.shape[1],
                    (i + 1) * ring.shape[1] + (j + 1) % ring.shape[1],
                    (i + 1) * ring.shape[1] + j,
                ]
                for i in range(ring.shape[0] - 1)
                for j in range(ring.shape[1])
            ],
            np.full(ring.shape[0] * ring.shape[1], 4),
        )
    )
    # люверсы и шнурки
    PS, NS = P.reshape(U, V, 3), N

    def eyelet(side, yb_, inset=0.0085):
        half = np.arange(0, nu) if side > 0 else np.arange(U - 1, nu - 1, -1)
        i = half[np.argmin(np.abs(S[half, 0, 1] - yb_))]
        k = np.argmin(np.abs(arc[i, -1] - arc[i] - inset))
        return PS[i, k], NS[i, k]

    ys = np.linspace(0.640, 0.372, 8) * L
    EL = [eyelet(1, q) for q in ys]
    EM = [eyelet(-1, q) for q in ys]
    lv, lf = [], []

    def ribbon(a, na, b, nb, lift, wid=0.0068, t=0.0011, n=22):
        u = np.linspace(0, 1, n)[:, None]
        mid = (a + b) / 2
        nm = na + nb
        nm /= np.linalg.norm(nm)
        c = a * (1 - u) + b * u + nm * (lift * np.sin(np.pi * u) ** 0.6) + na * (1 - u) * 0.0016 + nb * u * 0.0016
        tan = np.gradient(c, axis=0)
        tan /= np.linalg.norm(tan, axis=1)[:, None]
        nor = na * (1 - u) + nb * u + nm * 1.2
        nor -= tan * (nor * tan).sum(1)[:, None]
        nor /= np.linalg.norm(nor, axis=1)[:, None]
        w = np.cross(tan, nor)
        prof = [(-1, 0), (-0.92, 0.8), (-0.5, 1.0), (0, 1.05), (0.5, 1.0), (0.92, 0.8), (1, 0), (0.9, -0.7), (0, -0.9), (-0.9, -0.7)]
        o = len(lv) and sum(len(x) for x in lv)
        r = np.stack([c + w * (p * wid / 2) + nor * (q * t) for p, q in prof], 1)
        lv.append(r.reshape(-1, 3))
        k = len(prof)
        for i in range(n - 1):
            for j in range(k):
                lf.append([o + i * k + j, o + i * k + (j + 1) % k, o + (i + 1) * k + (j + 1) % k, o + (i + 1) * k + j])

    ribbon(*EL[0], *EM[0], 0.0030)
    for i in range(7):
        ribbon(*EL[i], *EM[i + 1], 0.0042)
        ribbon(*EM[i], *EL[i + 1], 0.0062)
    ribbon(*EL[7], *EM[7], 0.0060)
    LV = np.concatenate(lv)
    parts.append(('laces', LV, lf, np.full(len(LV), 7)))
    # подошва-«чаша»: профиль стенки обходит след
    prof = np.array(
        [
            (-0.012, 1.00, 1),
            (-0.004, 1.00, 1),
            (-0.0005, 0.985, 1),
            (0.0012, 0.955, 1),
            (0.0018, 0.90, 1),
            (0.0020, 0.86, 1),
            (0.0010, 0.845, 5),
            (0.0010, 0.815, 5),
            (0.0022, 0.80, 1),
            (0.0030, 0.70, 1),
            (0.0036, 0.55, 1),
            (0.0040, 0.36, 1),
            (0.0040, 0.305, 1),
            (0.0030, 0.295, 2),
            (0.0030, 0.275, 2),
            (0.0048, 0.262, 2),
            (0.0052, 0.20, 2),
            (0.0050, 0.08, 2),
            (0.0036, 0.015, 2),
            (0.0005, 0.0, 2),
            (-0.010, 0.0, 2),
            (-0.030, 0.0, 2),
        ]
    )
    o1, n1 = outline(1, 0, nu)
    o2, n2 = outline(-1, 0, nu)
    O = np.concatenate([o1, o2[::-1][1:-1]])
    NN = np.concatenate([n1, n2[::-1][1:-1]])
    M = len(O)
    zt, zb = ztop(O[:, 1]), spring(O[:, 1])
    sm = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(O, axis=0), axis=1))])
    rows = []
    mats = []
    for off, f, m_ in prof:
        ox = O + NN * off
        zz = zb + (zt - zb) * f
        rows.append(np.stack([ox[:, 0], ox[:, 1], zz], 1))
        mats.append(np.full(M, {1: 8, 2: 9, 5: 10}[m_]))
    R = np.stack(rows, 1)
    Mt = np.stack(mats, 1)
    fs = [
        [i * R.shape[1] + j, i * R.shape[1] + j + 1, ((i + 1) % M) * R.shape[1] + j + 1, ((i + 1) % M) * R.shape[1] + j]
        for i in range(M)
        for j in range(R.shape[1] - 1)
    ]
    bot = [i * R.shape[1] + R.shape[1] - 1 for i in range(M)]
    fs.append(bot[::-1])
    parts.append(('sole', R.reshape(-1, 3), fs, Mt.ravel()))
    return parts


MATS = ['quarter', 'ankle', 'overlay', 'collar', 'nylon', 'thread', 'hole', 'lace', 'midsole', 'outsole', 'groove']
