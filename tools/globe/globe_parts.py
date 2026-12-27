"""Снежный шар: подставка, снег, ёлка, фонарь, снеговик, подарки. Радиус стекла = 1, центр шара — начало координат, Z вверх,
зритель смотрит со стороны −Y (вглубь — +Y). Только геометрия (numpy), материалы — в scene.py."""

import numpy as np
from scipy.interpolate import PchipInterpolator as PC
from scipy.spatial import cKDTree
from parts import grid_f, gnorm, ss, vnoise


def lathe(pr, nu=256, close=False):
    pr = np.array(pr, float)
    a = np.linspace(0, 2 * np.pi, nu, endpoint=False)
    S = np.stack([np.sin(a)[:, None] * pr[:, 0], -np.cos(a)[:, None] * pr[:, 0], np.broadcast_to(pr[:, 1], (nu, len(pr)))], 2)
    return S.reshape(-1, 3), grid_f(nu, len(pr), True)


def smooth_prof(pts, n=160):
    p = np.array(pts, float)
    t = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
    u = np.linspace(0, t[-1], n)
    return np.stack([PC(t, p[:, 0])(u), PC(t, p[:, 1])(u)], 1)


def torus(r, z, tr, tz=None, nu=256, nv=20):
    b = np.linspace(0, 2 * np.pi, nv, endpoint=False)
    tz = tz or tr
    a = np.linspace(0, 2 * np.pi, nu, endpoint=False)
    R = r + np.cos(b) * tr
    S = np.stack([np.sin(a)[:, None] * R, -np.cos(a)[:, None] * R, np.broadcast_to(z + np.sin(b) * tz, (nu, nv))], 2)
    return S.reshape(-1, 3), [
        [i * nv + j, ((i + 1) % nu) * nv + j, ((i + 1) % nu) * nv + (j + 1) % nv, i * nv + (j + 1) % nv] for i in range(nu) for j in range(nv)
    ]


def merge(ms):
    V, F, o = [], [], 0
    for v, f in ms:
        V.append(np.asarray(v, float))
        F += [[i + o for i in q] for q in f]
        o += len(v)
    return np.concatenate(V), F


FLOOR = -1.235
BODY = [
    (0.700, -0.690),
    (0.742, -0.690),
    (0.758, -0.700),
    (0.7615, -0.715),
    (0.7615, -0.752),
    (0.768, -0.768),
    (0.792, -0.786),
    (0.822, -0.822),
    (0.845, -0.872),
    (0.858, -0.930),
    (0.8655, -0.990),
    (0.8690, -1.045),
    (0.8680, -1.066),
    (0.8600, -1.076),
]
PLINTH = [
    (0.8600, -1.076),
    (0.8850, -1.094),
    (0.9080, -1.100),
    (0.9235, -1.112),
    (0.9310, -1.134),
    (0.9325, -1.165),
    (0.9280, -1.195),
    (0.9150, -1.217),
    (0.8950, -1.230),
    (0.8700, FLOOR),
    (0, FLOOR),
]
RINGS = [(0.7640, -0.7060, 0.0230, 0.0165), (0.8890, -1.0850, 0.0165, 0.0150)]


def body_r(z):
    p = smooth_prof(BODY, 400)
    o = np.argsort(p[:, 1])
    return np.interp(z, p[o, 1], p[o, 0])


# ── снег ──
SR, SZ = 0.735, -0.478  # радиус холма и высота в центре
PADS = []  # (x, y, радиус, высота) — снег у предметов; (…, −) — вмятина


def ground(x, y, fine=True):
    r = np.hypot(x, y)
    k = np.clip(r / SR, 0, 1)
    z = SZ - 0.070 * k**2 - 0.030 * k**6
    P = np.stack([x, y, 0 * x], -1)
    z = z + (1 - k**4) * (0.0150 * vnoise(P, 5.5, 31) + 0.0105 * vnoise(P, 12, 32) + 0.0060 * vnoise(P, 25, 33))
    for px, py, pr, ph in PADS:
        d = np.hypot(x - px, y - py) / pr
        z = z + ph * np.exp(-(d**2) * 1.6)
    return z


def snow(nu=720, nr=330, ne=110):
    a = np.linspace(0, 2 * np.pi, nu, endpoint=False)
    rr = np.linspace(0.0005, 0.655, nr)
    X = np.sin(a)[:, None] * rr
    Y = -np.cos(a)[:, None] * rr
    Z = ground(X, Y)
    z1 = Z[:, -1]
    wob = 0.012 * vnoise(np.stack([np.sin(a), np.cos(a), 0 * a], 1), 5, 40) + 0.006 * vnoise(np.stack([np.sin(a), np.cos(a), 0 * a], 1), 14, 41)
    q = np.linspace(0, 1, ne + 1)[1:]
    ed = smooth_prof(
        [(0.655, 0), (0.692, -0.012), (0.720, -0.034), (0.7340, -0.068), (0.7330, -0.108), (0.718, -0.150), (0.692, -0.190), (0.60, -0.215)], 400
    )
    u = np.linspace(0, 1, 400)
    er = np.interp(q, u, ed[:, 0])
    ez = np.interp(q, u, ed[:, 1])
    w = np.sin(np.pi * np.clip(q * 1.1, 0, 1))
    Re = er[None] + wob[:, None] * w[None]
    Ze = z1[:, None] + ez[None]
    S = np.concatenate([np.stack([X, Y, Z], 2), np.stack([np.sin(a)[:, None] * Re, -np.cos(a)[:, None] * Re, Ze], 2)], 1)
    N = gnorm(S, True)
    N = np.where(N[..., 2:] < -0.99, -N, N)
    N = N if N[0, nr // 3, 2] > 0 else -N
    edge = np.concatenate([np.zeros(nr), w])[None]
    h = (
        0.0062 * vnoise(S, 44, 34)
        + 0.0050 * vnoise(S, 88, 35)
        + 0.0032 * vnoise(S, 180, 36)
        + edge * (0.0065 * vnoise(S, 38, 37) + 0.0045 * vnoise(S, 80, 38))
    )
    rng = np.random.default_rng(9)
    P = S.reshape(-1, 3)
    grains = P[rng.integers(0, len(P), 15000)]
    d, _ = cKDTree(grains).query(P, k=1)
    h = h + (0.0034 * np.sqrt(np.clip(1 - (d / 0.0060) ** 2, 0, 1))).reshape(h.shape) * (0.45 + 0.55 * edge)  # зёрна и комочки
    h *= ss(0, 0.02, np.concatenate([rr, er]))[None]
    S = S + N * h[..., None]
    return S.reshape(-1, 3), grid_f(nu, S.shape[1], True), S


# ── ёлка: «лапы» из настоящих иголок (несколько видов), расставленные по стволу ──
TREE_H = 0.82
STAR_Z = TREE_H + 0.036


def tree_r(z):
    k = np.clip(z / TREE_H, 0, 1)
    return 0.262 * (1 - k) ** 0.88 + 0.012


def frond(seed, full=1.0):
    """одна лапа единичной длины вдоль +X; возвращает иголки (основание, конец, ширина), стебли и места для снега"""
    r = np.random.default_rng(seed)
    st = []  # стебли: точки
    n = 40
    t = np.linspace(0, 1, n)
    wig = r.uniform(-0.03, 0.03, 2)
    sag = r.uniform(0.10, 0.17)
    m = np.stack([t, wig[0] * np.sin(t * 3) + wig[1] * np.sin(t * 6), -sag * np.sin(t * np.pi * 0.9) + 0.10 * t**3], 1)
    st.append((m, 0))
    for i, u in enumerate(np.arange(0.14, 0.97, 0.062)):
        for sd in (1, -1):
            uu = np.clip(u + r.uniform(-0.014, 0.014), 0, 0.985)
            L = (0.40 * (1 - uu) ** 0.75 + 0.07) * r.uniform(0.82, 1.12)
            a = np.radians(r.uniform(44, 58)) * sd
            b = m[int(uu * (n - 1))]
            k = np.linspace(0, 1, 16)
            q = np.stack(
                [
                    b[0] + np.cos(a) * L * k + 0.10 * L * k**2,
                    b[1] + np.sin(a) * L * k,
                    b[2] - 0.10 * L * np.sin(k * 2.6) + r.uniform(-0.03, 0.05) * k * L,
                ],
                1,
            )
            st.append((q, 1))
            if L > 0.20:
                for w in (0.42, 0.68):
                    for s2 in (1, -1):
                        b2 = q[int(w * 15)]
                        L2 = L * 0.34 * r.uniform(0.8, 1.1)
                        a2 = a + s2 * np.radians(46)
                        k2 = np.linspace(0, 1, 9)
                        st.append((np.stack([b2[0] + np.cos(a2) * L2 * k2, b2[1] + np.sin(a2) * L2 * k2, b2[2] - 0.06 * L2 * k2], 1), 2))
    A, B, W, C, snow_ = [], [], [], [], []
    for q, lv in st:
        d = np.diff(q, axis=0)
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(d, axis=1))])
        step = 0.0088 / full
        u = np.arange(0.0, s[-1], step)
        c = np.stack([np.interp(u, s, q[:, j]) for j in range(3)], 1)
        T = np.stack([np.interp(u, (s[1:] + s[:-1]) / 2, d[:, j]) for j in range(3)], 1)
        T /= np.linalg.norm(T, axis=1)[:, None]
        for k in range(5):  # иголки вокруг стебля, больше сверху и по бокам
            ang = r.normal(np.radians([90, 25, 155, -15, 195][k]), 0.30, len(u))
            up = np.array([0, 0, 1.0])
            sdv = np.cross(T, up)
            sdv /= np.linalg.norm(sdv, axis=1)[:, None]
            nn = np.cross(sdv, T)
            rad = sdv * np.cos(ang)[:, None] + nn * np.sin(ang)[:, None]
            fw = r.uniform(0.55, 0.95, len(u))[:, None]
            dr = T * fw + rad
            dr /= np.linalg.norm(dr, axis=1)[:, None]
            ln = r.uniform(0.050, 0.072, len(u)) * (1 - 0.35 * (u / s[-1]) ** 4) * (1.0 if lv else 0.9)
            A.append(c)
            B.append(c + dr * ln[:, None])
            W.append(r.uniform(0.0044, 0.0060, len(u)))
            C.append(np.clip(r.normal(0.5, 0.22, len(u)) + 0.25 * (u / s[-1]), 0, 1))
        if lv < 2:
            for v in np.arange(0.30 if lv == 0 else 0.22, 1.0, 0.045 / max(s[-1], 0.2)):
                if r.random() < 0.42:
                    p = np.array([np.interp(v * s[-1], s, q[:, j]) for j in range(3)])
                    snow_.append((*p, r.uniform(0.020, 0.036) * (1.15 if lv == 0 else 1) * (0.75 + 0.5 * v)))
    return dict(a=np.concatenate(A), b=np.concatenate(B), w=np.concatenate(W), c=np.concatenate(C), stems=st, snow=np.array(snow_))


def needles_mesh(f):
    """иголка — тонкая грань-ромб (два треугольника), чуть изогнута"""
    a, b, w = f['a'], f['b'], f['w']
    d = b - a
    r = np.random.default_rng(1)
    n = np.cross(d, r.normal(size=d.shape))
    n /= np.linalg.norm(n, axis=1)[:, None]
    m = a + d * 0.42
    V = np.stack([a, m + n * w[:, None] / 2, b, m - n * w[:, None] / 2], 1).reshape(-1, 3)
    k = np.arange(len(a)) * 4
    return V, np.stack([k, k + 1, k + 2, k + 3], 1).tolist(), np.repeat(f['c'], 4), np.tile([0.35, 0.8, 1.0, 0.8], len(a))


def stems_mesh(f):
    ms = []
    for q, lv in f['stems']:
        r0 = (0.0105, 0.0060, 0.0036)[lv]
        T = np.gradient(q, axis=0)
        T /= np.linalg.norm(T, axis=1)[:, None]
        s = np.cross(T, [0, 0, 1.0])
        s /= np.linalg.norm(s, axis=1)[:, None]
        n = np.cross(s, T)
        a = np.linspace(0, 2 * np.pi, 5, endpoint=False)
        rr = np.linspace(r0, r0 * 0.35, len(q))
        S = q[:, None] + (s[:, None] * np.cos(a)[None, :, None] + n[:, None] * np.sin(a)[None, :, None]) * rr[:, None, None]
        ms.append(
            (
                S.reshape(-1, 3),
                [[i * 5 + j, i * 5 + (j + 1) % 5, (i + 1) * 5 + (j + 1) % 5, (i + 1) * 5 + j] for i in range(len(q) - 1) for j in range(5)],
            )
        )
    return merge(ms)


def frond_snow(f, seed=0, h=0.016):
    """снег, лежащий на лапе: слитые приплюснутые комки (объёмная сетка)"""
    from skimage.measure import marching_cubes

    s = f['snow']
    lo = s[:, :3].min(0) - 0.08
    hi = s[:, :3].max(0) + 0.08
    ax = [np.arange(lo[i], hi[i], h) for i in range(3)]
    G = np.stack(np.meshgrid(*ax, indexing='ij'), -1)
    P = G.reshape(-1, 3)
    val = np.zeros(len(P))
    t = cKDTree(P)
    for x, y, z, r in s:
        i = np.array(t.query_ball_point([x, y, z + r * 0.45], r * 2.2))
        if len(i):
            d = (P[i] - [x, y, z + r * 0.45]) / [r, r, r * 0.62]
            val[i] += np.clip(1 - (d**2).sum(1) / 4, 0, 1) ** 2
    val = val.reshape(G.shape[:3]) * (1 + 0.16 * vnoise(G, 60, 50 + seed))
    val = np.pad(val, 1)
    V, F, _, _ = marching_cubes(val, 0.42, spacing=(h,) * 3)
    return V + lo - h, F.tolist()


def tree_layout(seed=5):
    """(вид лапы, матрица 4×4, снег ли) для каждой лапы; ось ёлки — Z, основание в нуле"""
    r = np.random.default_rng(seed)
    out = []
    z = 0.055
    i = 0
    while z < TREE_H * 0.972:
        k = z / TREE_H
        ln = tree_r(z) * r.uniform(0.92, 1.10) + 0.012
        az = i * 2.399963 + r.uniform(-0.25, 0.25)
        pitch = np.radians(np.interp(k, [0, 0.3, 0.7, 1], [-14, -4, 14, 46]) + r.uniform(-6, 6))
        roll = np.radians(r.uniform(-12, 12))
        cz, sz, cp, sp, cr, sr = np.cos(az), np.sin(az), np.cos(pitch), np.sin(pitch), np.cos(roll), np.sin(roll)
        Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
        Ry = np.array([[cp, 0, -sp], [0, 1, 0], [sp, 0, cp]])
        Rx = np.array([[1, 0, 0], [0, cr, -sr], [0, sr, cr]])
        wd = np.interp(k, [0, 0.6, 1], [1.0, 1.05, 0.8])
        M = np.eye(4)
        M[:3, :3] = Rz @ Ry @ Rx @ np.diag([ln, ln * wd, max(ln, 0.075) * 1.0])
        M[:3, 3] = [0, 0, z]
        out.append((int(r.integers(0, 5)), M, r.random() < 0.60))
        z += np.interp(k, [0, 0.5, 1], [0.0030, 0.0036, 0.0058])
        i += 1
    return out


def garland(seed=2, turns=4.3, n=40):
    """провод спиралью, провисает между ветками; лампочки"""
    r = np.random.default_rng(seed)
    u = np.linspace(0, 1, 420)
    z = 0.115 + (u**0.92) * (TREE_H - 0.20)
    a = u * 2 * np.pi * turns + 0.5
    rad = tree_r(z) * 1.02 + 0.010
    sag = 0.5 + 0.5 * np.cos(u * 2 * np.pi * n * 0.5)
    P = np.stack([np.cos(a) * rad * (1 - 0.03 * sag), np.sin(a) * rad * (1 - 0.03 * sag), z - 0.012 * sag * (1 - u * 0.5)], 1)
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    q = np.linspace(0.01, 0.985, n) * s[-1]
    B = np.stack([np.interp(q, s, P[:, k]) for k in range(3)], 1)
    return P, B, np.array([(0, 1, 0, 2, 0, 1, 2)[i % 7] for i in range(n)])


def tube_mesh(P, r, k=6):
    T = np.gradient(P, axis=0)
    T /= np.linalg.norm(T, axis=1)[:, None]
    s = np.cross(T, [0, 0, 1.0])
    s /= np.linalg.norm(s, axis=1)[:, None]
    n = np.cross(s, T)
    a = np.linspace(0, 2 * np.pi, k, endpoint=False)
    S = P[:, None] + (s[:, None] * np.cos(a)[None, :, None] + n[:, None] * np.sin(a)[None, :, None]) * r
    return S.reshape(-1, 3), [
        [i * k + j, i * k + (j + 1) % k, (i + 1) * k + (j + 1) % k, (i + 1) * k + j] for i in range(len(P) - 1) for j in range(k)
    ]


def star(R=0.056, r=0.0235, d=0.0165):
    """объёмная звезда с гранями"""
    V = [(0, -d, 0), (0, d, 0)]
    F = []
    for i in range(10):
        a = np.pi / 2 + i * np.pi / 5
        q = R if i % 2 == 0 else r
        V.append((np.cos(a) * q, 0, np.sin(a) * q))
    for i in range(10):
        j = (i + 1) % 10
        F += [[0, 2 + i, 2 + j][::-1], [1, 2 + i, 2 + j]]
    return np.array(V, float), F


# ── фонарь (высота .88), снеговик, подарки ──
def prism(pr, n=6, rot=0.0, sub=6):
    """тело вращения с n гранями"""
    pr = np.array(pr, float)
    a = np.arange(n * sub) / (n * sub) * 2 * np.pi
    k = np.cos(np.pi / n) / np.cos(((a + rot) % (2 * np.pi / n)) - np.pi / n)
    S = np.stack(
        [np.sin(a)[:, None] * k[:, None] * pr[:, 0], -np.cos(a)[:, None] * k[:, None] * pr[:, 0], np.broadcast_to(pr[:, 1], (len(a), len(pr)))], 2
    )
    return S.reshape(-1, 3), grid_f(len(a), len(pr), True)


def snowcap(r, z, h, seed, nu=90, nv=26, n=0, droop=0.25):
    """шапка снега: купол с неровным свисающим краем"""
    a = np.linspace(0, 2 * np.pi, nu, endpoint=False)
    t = np.linspace(0, 1, nv)
    rr = r * np.sin(t * np.pi / 2 * 1.12) / np.sin(np.pi / 2 * 1.12)
    zz = h * np.cos(t * np.pi / 2 * 1.18)
    k = np.ones(nu) if not n else np.cos(np.pi / n) / np.cos((a % (2 * np.pi / n)) - np.pi / n)
    w = vnoise(np.stack([np.sin(a), np.cos(a), 0 * a], 1), 4.2, seed)
    S = np.stack(
        [np.sin(a)[:, None] * k[:, None] * rr, -np.cos(a)[:, None] * k[:, None] * rr, z + zz[None] - h * droop * (t[None] ** 4) * (1 + w[:, None])], 2
    )
    N = gnorm(S, True)
    N = N if N[0, 4, 2] > 0 else -N
    h_ = h * 0.10 * vnoise(S / r, 5.0, seed + 1) + h * 0.05 * vnoise(S / r, 13, seed + 2)
    S = S + N * h_[..., None] * ss(0, 0.06, t)[None, :, None]
    return S.reshape(-1, 3), grid_f(nu, nv, True)


def lamp():
    P = {}
    iron = [
        lathe(
            [
                (0, 0),
                (0.082, 0),
                (0.082, 0.010),
                (0.0835, 0.014),
                (0.0835, 0.030),
                (0.080, 0.036),
                (0.070, 0.040),
                (0.068, 0.046),
                (0.071, 0.052),
                (0.071, 0.060),
                (0.066, 0.066),
                (0.060, 0.070),
            ],
            72,
        )
    ]
    pr = smooth_prof([(0.060, 0.070), (0.050, 0.092), (0.040, 0.125), (0.033, 0.160), (0.029, 0.185), (0.0275, 0.196)], 40)
    a = np.linspace(0, 2 * np.pi, 160, endpoint=False)
    fl = 1 + 0.055 * np.cos(a * 12)[:, None] * np.sin(np.linspace(0, np.pi, 40))[None] ** 0.5
    S = np.stack([np.sin(a)[:, None] * pr[:, 0] * fl, -np.cos(a)[:, None] * pr[:, 0] * fl, np.broadcast_to(pr[:, 1], (160, 40))], 2)
    iron.append((S.reshape(-1, 3), grid_f(160, 40, True)))
    iron.append(
        lathe(
            smooth_prof([(0.0275, 0.196), (0.0320, 0.200), (0.0325, 0.208), (0.029, 0.214), (0.024, 0.218), (0.0215, 0.226), (0.0190, 0.236)], 30), 72
        )
    )
    pz = np.linspace(0.236, 0.612, 30)
    fl = (1 + 0.075 * np.cos(a * 10)[:, None]) * np.ones((1, 30))
    S = np.stack([np.sin(a)[:, None] * 0.0175 * fl, -np.cos(a)[:, None] * 0.0175 * fl, np.broadcast_to(pz, (160, 30))], 2)
    iron.append((S.reshape(-1, 3), grid_f(160, 30, True)))
    iron.append(
        lathe(
            smooth_prof(
                [
                    (0.0175, 0.612),
                    (0.0225, 0.616),
                    (0.0235, 0.622),
                    (0.0215, 0.629),
                    (0.0165, 0.634),
                    (0.0170, 0.642),
                    (0.0225, 0.652),
                    (0.0290, 0.664),
                    (0.0330, 0.674),
                    (0.0335, 0.680),
                    (0.0300, 0.684),
                ],
                40,
            ),
            72,
        )
    )
    iron.append(prism([(0, 0.681), (0.0460, 0.681), (0.0490, 0.684), (0.0490, 0.692), (0.0455, 0.695), (0, 0.695)]))
    for i in range(6):  # рёбра фонаря
        q = (i + 0.0) * np.pi / 3
        b0, b1 = np.array([np.sin(q) * 0.0455, -np.cos(q) * 0.0455, 0.694]), np.array([np.sin(q) * 0.0725, -np.cos(q) * 0.0725, 0.794])
        iron.append(tube_mesh(np.linspace(b0, b1, 6), 0.0034, 8))
    for z, r in ((0.697, 0.0462), (0.790, 0.0715)):
        iron.append(tube_mesh(np.array([[np.sin(i * np.pi / 3) * r, -np.cos(i * np.pi / 3) * r, z] for i in range(7)]) + 0, 0.0030, 8))
    iron.append(
        prism(
            [
                (0, 0.792),
                (0.0770, 0.792),
                (0.0880, 0.796),
                (0.0900, 0.801),
                (0.0820, 0.810),
                (0.0600, 0.824),
                (0.0400, 0.836),
                (0.0230, 0.844),
                (0.0170, 0.848),
                (0, 0.848),
            ]
        )
    )
    iron.append(
        lathe(
            smooth_prof(
                [(0.0170, 0.846), (0.0120, 0.852), (0.0125, 0.857), (0.0215, 0.863), (0.0250, 0.872), (0.0245, 0.882), (0.0170, 0.892), (0, 0.895)],
                40,
            ),
            48,
        )
    )
    P['iron'] = merge(iron)
    P['glass'] = prism([(0.0435, 0.696), (0.0700, 0.791)], sub=1)
    P['bulb'] = lathe(
        smooth_prof([(0, 0.706), (0.0100, 0.710), (0.0165, 0.724), (0.0185, 0.740), (0.0150, 0.757), (0.0075, 0.768), (0, 0.771)], 24), 32
    )
    P['snow'] = merge([snowcap(0.0880, 0.806, 0.040, 3, n=6), snowcap(0.0225, 0.880, 0.022, 7, 48, 16), snowcap(0.0345, 0.204, 0.012, 11, 60, 14)])
    return P


def ball(r, c, sq=1.0, seed=0, n=120, amp=0.010):
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    t = np.linspace(0.001, np.pi - 0.001, n // 2)
    S = np.stack([np.sin(a)[:, None] * np.sin(t), -np.cos(a)[:, None] * np.sin(t), np.broadcast_to(np.cos(t), (n, n // 2)) * sq], 2)
    h = (
        1
        + amp * vnoise(S, 3.2, seed)
        + amp * 0.7 * vnoise(S, 9, seed + 1)
        + amp * 0.5 * vnoise(S, 24, seed + 2)
        + amp * 0.4 * vnoise(S, 52, seed + 3)
    )
    S = S * r * h[..., None] + np.array(c)
    return S.reshape(-1, 3), grid_f(n, n // 2, True)


def snowman():
    """лицом к −Y; высота около .42"""
    P = {}
    P['snow'] = merge([ball(0.0930, (0, 0, 0.082), 0.92, 60), ball(0.0660, (0, -0.002, 0.213), 0.95, 64), ball(0.0520, (0, -0.004, 0.305), 0.97, 68)])
    coal = []

    def on(c, r, az, el, s):
        d = np.array([np.sin(az) * np.cos(el), -np.cos(az) * np.cos(el), np.sin(el)])
        coal.append(ball(s, np.array(c) + d * (r * 0.985), 0.85, 70 + len(coal), 20, 0.06))

    for x in (-0.36, 0.36):
        on((0, -0.004, 0.305), 0.052, x, 0.24, 0.0066)
    for x in np.linspace(-0.52, 0.52, 9):
        on((0, -0.004, 0.305), 0.052, x, -0.42 + 0.30 * (x / 0.52) ** 2, 0.0027)
    for e in (0.30, -0.06):
        on((0, -0.002, 0.213), 0.066, 0.04, e, 0.0072)
    for e in (0.52, 0.16, -0.16):
        on((0, 0, 0.082), 0.093, 0.03, e, 0.0076)
    P['coal'] = merge(coal)
    t = np.linspace(0, 1, 26)
    nz = lathe(np.stack([0.0092 * (1 - t) ** 0.8 * (1 + 0.05 * np.sin(t * 60)), t * 0.062], 1), 24)
    V = nz[0]
    V = np.stack([V[:, 0], -V[:, 2], V[:, 1] + 0.006 * (V[:, 2] / 0.062) ** 2], 1) + [0, -0.052, 0.305]
    P['carrot'] = (V, nz[1])
    # шарф: вязаный валик и хвост с бахромой
    a = np.linspace(0, 2 * np.pi, 260, endpoint=False)
    b = np.linspace(0, 2 * np.pi, 28, endpoint=False)
    kn = 0.0011 * np.sin(a * 60)[:, None] * np.cos(b * 5)[None]
    rr = 0.0135 + 0.0016 * np.sin(b * 2 + 1)[None] + kn
    R = 0.0475 + rr * np.cos(b)
    S = np.stack([np.sin(a)[:, None] * R, -np.cos(a)[:, None] * R - 0.003, 0.262 + rr * np.sin(b) * 0.95 + 0.004 * np.sin(a)[:, None]], 2)
    sc = [
        (
            S.reshape(-1, 3),
            [
                [i * 28 + j, ((i + 1) % 260) * 28 + j, ((i + 1) % 260) * 28 + (j + 1) % 28, i * 28 + (j + 1) % 28]
                for i in range(260)
                for j in range(28)
            ],
        )
    ]
    u = np.linspace(-1, 1, 18)
    v = np.linspace(0, 1, 70)
    X = 0.027 + 0.0145 * u[None] + 0.006 * v[:, None]
    Z = 0.258 - 0.088 * v[:, None] + 0 * X
    Y = -0.052 - 0.016 * np.sin(v * 2.4)[:, None] - 0.004 * (1 - u**2)[None] + 0.0009 * np.sin(v * 130)[:, None] * np.cos(u * 14)[None]
    T = np.stack([X, Y, Z], 2)
    B = T + [0, 0.0065, 0]
    ring = np.concatenate([T, B[:, ::-1]], 1)
    k = ring.shape[1]
    sc.append(
        (ring.reshape(-1, 3), [[i * k + j, i * k + (j + 1) % k, (i + 1) * k + (j + 1) % k, (i + 1) * k + j] for i in range(69) for j in range(k)])
    )
    for i in range(9):
        x = 0.033 + 0.0145 * (-0.92 + i * 0.23)
        q = np.linspace(0, 1, 6)[:, None]
        sc.append(tube_mesh(np.array([x, -0.0600, 0.171]) + q * np.array([0.0015 * np.sin(i * 2), 0.002, -0.016]), 0.0014, 5))
    P['scarf'] = merge(sc)
    tw = []
    for s in (-1, 1):  # руки-веточки
        p = np.array([(s * 0.055, 0, 0.222), (s * 0.085, -0.006, 0.238), (s * 0.112, -0.010, 0.262), (s * 0.134, -0.012, 0.292)])
        q = np.linspace(0, 3, 24)
        L = np.stack([PC(range(4), p[:, k])(q) for k in range(3)], 1)
        tw.append(tube_mesh(L, 0.0040, 7))
        e = L[-7]
        for d, l in (((s * 0.030, -0.004, 0.006), 1), ((s * -0.006, -0.006, 0.030), 0.8), ((s * 0.022, 0.010, 0.022), 0.8)):
            tw.append(tube_mesh(e + np.linspace(0, l, 7)[:, None] * np.array(d), 0.0026, 6))
    P['twig'] = merge(tw)
    hat = [
        lathe(
            smooth_prof(
                [
                    (0, 0.346),
                    (0.050, 0.345),
                    (0.0605, 0.3455),
                    (0.0630, 0.348),
                    (0.0605, 0.3505),
                    (0.050, 0.351),
                    (0.0410, 0.352),
                    (0.0392, 0.360),
                    (0.0395, 0.400),
                    (0.0410, 0.4095),
                    (0.0385, 0.4125),
                    (0, 0.4135),
                ],
                90,
            ),
            80,
        )
    ]
    P['hat'] = merge(hat)
    P['band'] = lathe([(0.0396, 0.3535), (0.0408, 0.3545), (0.0408, 0.3655), (0.0396, 0.3665)], 80)
    P['cap'] = merge([snowcap(0.0395, 0.4095, 0.013, 21, 60, 16), snowcap(0.0600, 0.3500, 0.0030, 23, 90, 12)])
    q = np.radians(-7)
    Rm = np.array([[np.cos(q), 0, np.sin(q)], [0, 1, 0], [-np.sin(q), 0, np.cos(q)]])
    for k in ('hat', 'band', 'cap'):
        P[k] = ((P[k][0] - [0, 0, 0.345]) @ Rm.T + [0.002, -0.002, 0.345], P[k][1])
    return P


def rbox(w, d, h, r, z0=0, n=26):
    """коробка со скруглёнными рёбрами"""
    g = np.linspace(-1, 1, n)
    A, B = np.meshgrid(g, g, indexing='ij')
    o = np.ones_like(A)
    ms = []
    hw = np.array([w, d, h]) / 2
    for p in ((A, -o, B), (-A, o, B), (o, A, B), (-o, -A, B), (A, B, o), (A, -B, -o)):
        q = np.stack(p, 2) * hw
        c = np.clip(q, -(hw - r), hw - r)
        v = q - c
        l = np.linalg.norm(v, axis=2, keepdims=True)
        S = c + v / np.maximum(l, 1e-9) * r
        ms.append(((S + [0, 0, z0 + h / 2]).reshape(-1, 3), grid_f(n, n)))
    return merge(ms)


def band(P, W, t=0.0012):
    """лента по линии P с направлением ширины W"""
    T = np.gradient(P, axis=0)
    T /= np.linalg.norm(T, axis=1)[:, None] + 1e-9
    N = np.cross(T, W)
    N /= np.linalg.norm(N, axis=1)[:, None] + 1e-9
    u = np.linspace(-1, 1, 7)
    up = P[:, None] + W[:, None] * u[None, :, None] + N[:, None] * (t * (1 - 0.3 * u**6))[None, :, None]
    dn = P[:, None] + W[:, None] * u[None, :, None] - N[:, None] * t
    R = np.concatenate([up, dn[:, ::-1]], 1)
    k = R.shape[1]
    return R.reshape(-1, 3), [
        [i * k + j, i * k + (j + 1) % k, (i + 1) * k + (j + 1) % k, (i + 1) * k + j] for i in range(len(P) - 1) for j in range(k)
    ]


def gift(w, d, h, seed=0):
    P = {}
    lid = h * 0.24
    P['box'] = merge([rbox(w * 0.965, d * 0.965, h * 0.80, 0.0025), rbox(w, d, lid, 0.0030, h - lid)])
    rw = w * 0.085
    e = 0.0012
    rb = []
    for ax in (0, 1):
        a, b = (w, d) if ax == 0 else (d, w)
        L = [
            (-a / 2 * 0.965 - e, 0.001),
            (-a / 2 * 0.965 - e, h - lid - 0.001),
            (-a / 2 - e, h - lid + 0.001),
            (-a / 2 - e, h - 0.003),
            (-a / 2 + 0.003, h + e),
            (0, h + e),
            (a / 2 - 0.003, h + e),
            (a / 2 + e, h - 0.003),
            (a / 2 + e, h - lid + 0.001),
            (a / 2 * 0.965 + e, h - lid - 0.001),
            (a / 2 * 0.965 + e, 0.001),
        ]
        L = np.array(L)
        q = np.linspace(0, len(L) - 1, 120)
        u = np.interp(q, range(len(L)), L[:, 0])
        z = np.interp(q, range(len(L)), L[:, 1])
        pth = np.stack([u, 0 * u, z], 1) if ax == 0 else np.stack([0 * u, u, z], 1)
        rb.append(band(pth, np.broadcast_to(np.array([0, rw, 0]) if ax == 0 else np.array([rw, 0, 0]), pth.shape)))
    r = np.random.default_rng(seed)
    s = min(w, d)
    for k, (az, l) in enumerate(((0.5, 1), (0.5 + np.pi, 1), (2.0, 0.82), (2.0 + np.pi, 0.82))):  # бант: петли
        t = np.linspace(0, 1, 40)
        az = az + r.uniform(-0.15, 0.15)
        L = s * 0.36 * l
        u = L * np.sin(np.pi * t) ** 0.8 * (0.55 + 0.45 * np.sin(np.pi * t))
        z = (
            h
            + 0.004
            + s * 0.22 * l * np.sin(2 * np.pi * np.clip(t * 0.5, 0, 0.5)) * np.where(t < 0.5, 0.25 + 1.1 * t, 1.35 - 1.1 * t)
            + 0.010 * (t - 0.5)
        )
        z = h + 0.003 + s * 0.20 * l * (np.sin(np.pi * t) ** 1.2) * (t * 1.5 + 0.12)
        d_ = np.array([np.cos(az), np.sin(az), 0])
        wd = np.array([-np.sin(az), np.cos(az), 0]) * rw * 0.95
        rb.append(band(d_ * u[:, None] + np.array([0, 0, 1]) * z[:, None], np.broadcast_to(wd, (40, 3)) * (0.45 + 0.55 * np.sin(np.pi * t))[:, None]))
    for az in (1.2, 1.2 + np.pi * 0.9):
        t = np.linspace(0, 1, 24)
        d_ = np.array([np.cos(az), np.sin(az), 0])
        wd = np.array([-np.sin(az), np.cos(az), 0]) * rw * 0.9
        rb.append(
            band(
                d_ * (t * s * 0.40)[:, None] + np.array([0, 0, 1]) * (h + 0.004 + s * 0.06 * np.sin(np.pi * t) * (1 - t * 0.4))[:, None],
                np.broadcast_to(wd, (24, 3)) * (0.5 + 0.5 * t)[:, None],
            )
        )
    rb.append(rbox(rw * 1.7, rw * 1.5, rw * 1.3, rw * 0.5, h + 0.001, 12))
    P['ribbon'] = merge(rb)
    sn = []
    for _ in range(3):
        x, y = r.uniform(-0.32, 0.32) * w, r.uniform(-0.32, 0.32) * d
        q = snowcap(s * r.uniform(0.13, 0.24), h - 0.001, 0.0055, int(r.integers(1, 999)), 40, 12)
        sn.append((q[0] + [x, y, 0], q[1]))
    P['snow'] = merge(sn)
    return P
