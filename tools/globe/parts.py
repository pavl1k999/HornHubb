"""Панама, шея, рюкзак, лямки, карманы — детали носорога, сделанные формулами по готовой одежде."""

import bpy, numpy as np
from scipy.interpolate import PchipInterpolator as PC
from scipy.spatial import cKDTree
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def ss(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def grid_f(nu, nv, wrap=False, off=0, flip=False):
    F = []
    for i in range(nu if wrap else nu - 1):
        for j in range(nv - 1):
            a, b = off + i * nv, off + ((i + 1) % nu) * nv
            q = [a + j, b + j, b + j + 1, a + j + 1]
            F.append(q[::-1] if flip else q)
    return F


def gnorm(S, wrap):
    du = np.roll(S, -1, 0) - np.roll(S, 1, 0) if wrap else np.gradient(S, axis=0)
    dv = np.gradient(S, axis=1)
    n = np.cross(du, dv)
    return n / (np.linalg.norm(n, axis=2, keepdims=True) + 1e-12)


def dash(s, period=0.0042, duty=0.72):
    return (np.abs((s / period) % 1 - 0.5) < duty / 2).astype(float)


def vnoise(P, f, seed=0):
    """гладкий шум: сумма случайных волн"""
    r = np.random.default_rng(seed)
    K = r.normal(size=(14, 3))
    K /= np.linalg.norm(K, axis=1)[:, None]
    K *= f * r.uniform(0.6, 1.5, (14, 1))
    ph = r.uniform(0, 6.28, 14)
    return np.sin(P.reshape(-1, 3) @ K.T + ph).sum(1).reshape(P.shape[:-1]) / 5


def hat(nu=420, tilt=5.5):
    # профиль снаружи: макушка → борт → поле → кромка → внутрь
    pr = np.array(
        [
            (0, 1.942),
            (0.040, 1.9405),
            (0.074, 1.9355),
            (0.094, 1.926),
            (0.1055, 1.912),
            (0.1110, 1.895),
            (0.1145, 1.873),
            (0.1185, 1.847),
            (0.1225, 1.822),
            (0.1255, 1.811),
            (0.138, 1.792),
            (0.156, 1.768),
            (0.172, 1.748),
            (0.1815, 1.7365),
        ]
    )
    t = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pr, axis=0), axis=1))])
    nv = 230
    v = np.linspace(0, t[-1], nv)
    r, z = PC(t, pr[:, 0])(v), PC(t, pr[:, 1])(v)
    a = np.linspace(0, 2 * np.pi, nu, endpoint=False)
    ex, ey = 1.0, 1.07
    S = np.stack([np.sin(a)[:, None] * r * ex, np.cos(a)[:, None] * r * ey, np.broadcast_to(z, (nu, nv))], 2)
    br = ss(0.128, 0.185, r)[None]
    cr = ss(0.05, 0.11, r)[None] * (1 - ss(0.12, 0.128, r)[None])
    S[..., 2] += br * (0.0055 * np.sin(a * 2 + 0.5)[:, None] + 0.0035 * np.sin(a * 3 + 2.1)[:, None] + 0.0016 * np.sin(a * 7)[:, None])
    S[..., :2] *= 1 + (br * 0.012 * np.sin(a * 3 + 0.3)[:, None])[..., None]
    N = gnorm(S, True)
    N = N if N[0, nv // 2] @ np.array([0, 1, 0.3]) > 0 else -N
    h = 0.0016 * vnoise(S, 34, 1) * cr + 0.0012 * vnoise(S, 60, 2) * cr + 0.0008 * vnoise(S, 40, 5) * (1 - cr)
    arc = a[:, None] * np.maximum(r, 0.02)[None]
    st = np.zeros((nu, nv))

    def line(c, col=v, wd=0.0007):
        return np.exp(-(((col - c) / wd) ** 2))[None]

    vb = t[8] + 0.004
    h -= 0.0022 * line(vb, wd=0.0014)
    for c in (vb - 0.0042, vb + 0.0045):
        st = np.maximum(st, line(c) * dash(arc))
    vt = t[5] - 0.006
    h += 0.0012 * line(vt, wd=0.0024)
    st = np.maximum(st, line(vt + 0.0050) * dash(arc))
    for c in np.linspace(vb + 0.015, t[-1] - 0.006, 6):
        st = np.maximum(st, line(c) * dash(arc))
        h -= 0.0007 * line(c, wd=0.0022)
    for c in (np.pi / 2, -np.pi / 2 + 2 * np.pi):  # боковые швы тульи
        d = (a - c)[:, None] * r[None]
        m = (v > vt - 0.002) & (v < vb)
        h -= 0.0013 * np.exp(-((d / 0.0011) ** 2)) * m
        st = np.maximum(st, np.exp(-(((np.abs(d) - 0.0042) / 0.0007) ** 2)) * dash(v)[None] * m)
    h += st * 0.0004
    P = S + N * h[..., None]
    # толщина кромки и изнанка поля
    e = P[:, -1]
    en = N[:, -1]
    T = P[:, -1] - P[:, -3]
    T /= np.linalg.norm(T, axis=1)[:, None]
    th = 0.0032
    rows = [e + T * (np.sin(q) * th * 0.6) - en * (1 - np.cos(q)) * th / 2 for q in np.linspace(0.3, np.pi, 6)]
    inn = P[:, ::-6] - N[:, ::-6] * th
    R = np.concatenate([P, np.stack(rows, 1), inn[:, 1:]], 1)
    stt = np.concatenate([st, np.zeros((nu, R.shape[1] - nv))], 1)
    c0 = np.array([0, -0.004, 1.80])
    q = np.radians(tilt)
    M = np.array([[1, 0, 0], [0, np.cos(q), -np.sin(q)], [0, np.sin(q), np.cos(q)]])
    V = (R.reshape(-1, 3) - c0) @ M.T + c0 + np.array([0, 0.006, 0])
    return V, grid_f(nu, R.shape[1], True), dict(stitch=stt.ravel())


def neck():
    """затылок и шея: толстая складчатая кожа носорога (лица нет)"""
    nu, nv = 260, 200
    a = np.linspace(0, 2 * np.pi, nu, endpoint=False)
    z = np.linspace(1.46, 1.90, nv)
    rx = PC([1.46, 1.55, 1.64, 1.72, 1.79, 1.85, 1.90], [0.122, 0.112, 0.110, 0.114, 0.114, 0.106, 0.085])(z)
    ry = PC([1.46, 1.55, 1.64, 1.72, 1.79, 1.85, 1.90], [0.116, 0.110, 0.112, 0.120, 0.122, 0.114, 0.09])(z)
    S = np.stack([np.sin(a)[:, None] * rx, 0.004 + np.cos(a)[:, None] * ry, np.broadcast_to(z, (nu, nv))], 2)
    N = gnorm(S, True)
    N = N if N[0, 90] @ np.array([0, 1, 0]) > 0 else -N
    fold = np.zeros((nu, nv))
    for zc, amp, wd in ((1.640, 0.0035, 0.008), (1.672, 0.0045, 0.009), (1.700, 0.0040, 0.008), (1.727, 0.0045, 0.009), (1.752, 0.0035, 0.008)):
        d = z[None] - zc - 0.006 * np.sin(a * 2 + zc * 40)[:, None] - 0.003 * np.sin(a * 5 + zc * 90)[:, None]
        fold += -amp * np.exp(-((d / wd * 2.2) ** 2)) + amp * 0.35 * np.exp(-(((np.abs(d) - 0.013) / 0.009) ** 2))
    # сетка мелких трещин
    rng = np.random.default_rng(3)
    n = 1500
    pts = np.stack([rng.uniform(0, 2 * np.pi, n) * 0.108, rng.uniform(1.46, 1.90, n) * 1.35], 1)
    pts = np.concatenate([pts, pts + [2 * np.pi * 0.108, 0], pts - [2 * np.pi * 0.108, 0]])
    q = np.stack([np.broadcast_to(a[:, None] * 0.108, (nu, nv)), np.broadcast_to(z * 1.35, (nu, nv))], 2).reshape(-1, 2)
    d, _ = cKDTree(pts).query(q, k=2)
    cr = ss(0.0022, 0.0, d[:, 1] - d[:, 0]).reshape(nu, nv)
    h = fold - 0.0011 * cr + 0.001 * vnoise(S, 70, 8)
    return (S + N * h[..., None]).reshape(-1, 3), grid_f(nu, nv, True), dict(crack=cr.ravel(), fold=np.clip(-fold / 0.008, 0, 1).ravel())


W, Hh, D = 0.345, 0.515, 0.140  # рюкзак: ширина, высота, глубина


def backpack(n=250, c=(0, 0.222, 1.292), lean=4.0):
    g = np.linspace(-1, 1, n)
    A, B = np.meshgrid(g, g, indexing='ij')
    o = np.ones_like(A)
    fs = {'back': (A, -o, B), 'front': (-A, o, B), 'l': (o, A, B), 'r': (-o, -A, B), 't': (A, B, o), 'b': (A, -B, -o)}
    VV, FF, at = [], [], {k: [] for k in ('stitch', 'stripe', 'zip', 'mesh')}
    off = 0
    for nm, (x, y, z) in fs.items():
        p = np.stack([x, y, z], 2)
        q = np.tan(p * np.pi / 4 * 0.999) if 0 else p
        e = 6.0
        r = (np.abs(q) ** e).sum(2) ** (-1 / e)
        p = q * r[..., None]
        X, Y, Z = p[..., 0], p[..., 1], p[..., 2]
        wx = W / 2 * (1 - 0.07 * ss(-0.2, 1, Z) - 0.02 * ss(-0.4, -1, Z))
        dp = D / 2 * (1 - 0.20 * ss(-0.1, 1, Z))
        puff = 1 + 0.10 * (1 - X**2) * (1 - (Z + 0.25) ** 2 * 0.7) * (Y > 0)
        S = np.stack([X * wx, Y * dp * puff + (dp - D / 2) * 0.6, Z * Hh / 2], 2)
        N = gnorm(S, False)
        m = S[n // 2, n // 2]
        N = N if N[n // 2, n // 2] @ m > 0 else -N
        h = 0.0011 * vnoise(S, 26, 11) + 0.0005 * vnoise(S, 70, 12)
        xm, zm = S[..., 0], S[..., 2]
        st = np.zeros_like(X)
        sr = np.zeros_like(X)
        zp = np.zeros_like(X)
        ms = np.zeros_like(X)
        fr = Y > 0.55

        def rr(hw, hh, rad, cx=0, cz=0):
            a = np.abs(xm - cx) - (hw - rad)
            b = np.abs(zm - cz) - (hh - rad)
            return np.hypot(np.maximum(a, 0), np.maximum(b, 0)) + np.minimum(np.maximum(a, b), 0) - rad

        d = rr(0.132, 0.220, 0.042)
        s = np.arctan2(zm, xm) * 0.16 + zm * 0.4
        pipe = fr * np.sqrt(np.clip(1 - (d / 0.0034) ** 2, 0, 1))
        h += 0.0036 * pipe - 0.0022 * fr * np.exp(-(((np.abs(d) - 0.0052) / 0.0016) ** 2))  # кант вокруг передней панели
        h += fr * 0.0045 * ss(0, -0.022, d)
        st = np.maximum(st, fr * np.exp(-(((d + 0.0115) / 0.0008) ** 2)) * dash(s))
        dz = zm + 0.158 + 0.006 * np.cos(xm * 14)
        inp = fr * (d < -0.004)
        h += inp * (0.0040 * ss(-0.001, 0.004, -dz) - 0.0030 * np.exp(-((dz / 0.0016) ** 2)))
        zp = np.maximum(zp, inp * (np.abs(dz) < 0.0022))
        st = np.maximum(st, inp * np.exp(-(((dz + 0.0065) / 0.0008) ** 2)) * dash(xm))
        # светоотражающая полоска наискосок
        x_ = -(xm - 0.022)
        u, w_ = (
            x_ * np.cos(np.radians(43)) + (zm - 0.100) * np.sin(np.radians(43)),
            -x_ * np.sin(np.radians(43)) + (zm - 0.100) * np.cos(np.radians(43)),
        )
        sr = fr * (np.abs(u - w_ * 0.9) < 0.056) * (np.abs(w_) < 0.0100)
        h += 0.0009 * sr
        # петли-крепления по углам панели
        for cx in (-1, 1):
            for cz in (-1, 1):
                d2 = np.hypot(xm - cx * 0.104, zm - cz * 0.188)
                ang = np.arctan2(zm - cz * 0.188, xm - cx * 0.104)
                cross = (np.abs(np.sin(2 * ang)) * d2 < 0.0040) & (d2 < 0.0125)
                st = np.maximum(st, fr * cross * 0.8)
                h += fr * cross * 0.0014
        # боковины: молния по кругу и карманы с резинкой
        yr = Y
        sd = (np.abs(X) > 0.72) & (np.abs(Y) < 0.80)
        dz2 = (yr - 0.30) * D / 2
        ed = (~fr) & (yr > -0.6)
        h += ed * (-0.0026 * np.exp(-((dz2 / 0.0017) ** 2)) + 0.0014 * np.exp(-(((np.abs(dz2) - 0.0056) / 0.0022) ** 2)))
        zp = np.maximum(zp, ed * (np.abs(dz2) < 0.0022) * (Z > -0.55))
        pk = sd * ss(-0.93, -0.88, Z) * ss(-0.030, -0.060, Z)
        h += pk * (0.0070 + 0.0030 * np.sin(yr * 19) * ss(-0.30, -0.07, Z))
        band = sd * ss(-0.12, -0.10, Z) * ss(-0.035, -0.055, Z)
        h += band * 0.0016
        ms = np.maximum(ms, pk * (1 - band))
        h += st * 0.0004
        P = S + N * h[..., None]
        q = np.radians(lean)
        P = P @ np.array([[1, 0, 0], [0, np.cos(q), np.sin(q)], [0, -np.sin(q), np.cos(q)]]) + np.array(c)
        VV.append(P.reshape(-1, 3))
        FF += grid_f(
            n,
            n,
            False,
            off,
            flip=(np.cross(P[n // 2 + 1, n // 2] - P[n // 2, n // 2], P[n // 2, n // 2 + 1] - P[n // 2, n // 2]) @ (P[n // 2, n // 2] - np.array(c)))
            < 0,
        )
        off += n * n
        for k, a in zip(('stitch', 'stripe', 'zip', 'mesh'), (st, sr, zp, ms)):
            at[k].append(np.asarray(a, float).ravel())
    return np.concatenate(VV), FF, {k: np.concatenate(v) for k, v in at.items()}


def bvh(*ms):
    V, F = [], []
    o = 0
    for v, f in ms:
        V += [tuple(map(float, x)) for x in v]
        F += [[i + o for i in q] for q in f]
        o += len(v)
    return BVHTree.FromPolygons(V, F)


def ribbon(path, nor, width, thick, n_across=17, edge=2.6):
    """плоская мягкая лента по пути (лямка)"""
    T = np.gradient(path, axis=0)
    T /= np.linalg.norm(T, axis=1)[:, None]
    N = nor - T * (nor * T).sum(1)[:, None]
    N /= np.linalg.norm(N, axis=1)[:, None]
    B = np.cross(T, N)
    u = np.linspace(-1, 1, n_across)
    pf = np.sqrt(np.clip(1 - np.abs(u) ** edge, 0, 1))
    w = np.broadcast_to(np.asarray(width), (len(path),))
    up = path[:, None] + B[:, None] * (u[None, :, None] * w[:, None, None] / 2) + N[:, None] * (pf[None, :, None] * thick)
    dn = path[:, None] + B[:, None] * (u[None, :, None] * w[:, None, None] / 2) - N[:, None] * (pf[None, :, None] * thick * 0.3)
    R = np.concatenate([up, dn[:, ::-1][:, 1:-1]], 1)
    k = R.shape[1]
    F = [[i * k + j, i * k + (j + 1) % k, (i + 1) * k + (j + 1) % k, (i + 1) * k + j] for i in range(len(path) - 1) for j in range(k)]
    st = np.zeros((len(path), k))
    st[:, 2] = st[:, n_across - 3] = 1
    return R.reshape(-1, 3), F, dict(stitch=(st * dash(np.arange(len(path)) * 0.004)[:, None]).ravel())


def patch(tree, axis_pt, out_dir, up, w, h, thick, nu=70, nv=90, bulge=0.006, rad=0.012, smooth=9, sag=0.0, lift=0.0015):
    """накладной карман/клапан: лист, лежащий на ткани; высоты сглажены, чтобы не повторять каждую складку"""
    out_dir = np.array(out_dir, float)
    out_dir /= np.linalg.norm(out_dir)
    up = np.array(up, float)
    up -= out_dir * (up @ out_dir)
    up /= np.linalg.norm(up)
    rt = np.cross(up, out_dir)
    a, b = np.linspace(-w / 2, w / 2, nu), np.linspace(-h / 2, h / 2, nv)
    O = np.array(axis_pt)[None, None] + rt * a[:, None, None] + up * b[None, :, None]
    dist = np.full((nu, nv), np.nan)
    for i in range(nu):
        for j in range(nv):
            r = tree.ray_cast(Vector(O[i, j] + out_dir * 0.30), Vector(-out_dir), 0.60)
            if r[0] is not None:
                dist[i, j] = 0.30 - r[3]
    dist = np.where(np.isnan(dist), np.nanmedian(dist), dist)
    from scipy.ndimage import gaussian_filter

    hi = gaussian_filter(dist, smooth, mode='nearest')
    hi = np.maximum(hi, gaussian_filter(np.maximum(dist, hi), smooth * 0.6, mode='nearest'))
    A, B_ = np.meshgrid(a, b, indexing='ij')
    q, p = np.abs(A) - (w / 2 - rad), np.abs(B_) - (h / 2 - rad)
    d = -(np.hypot(np.maximum(q, 0), np.maximum(p, 0)) + np.minimum(np.maximum(q, p), 0) - rad)
    prof = np.sqrt(np.clip(1 - (1 - np.clip(d / 0.007, 0, 1)) ** 2, 0, 1))
    puff = np.clip((1 - (2 * A / w) ** 2) * (1 - (2 * B_ / h) ** 2), 0, 1) ** 0.6
    hh = hi + lift + prof * thick + puff * bulge * (1 + sag * (-B_ / h * 2))
    s = np.where(np.abs(q) > np.abs(p), B_, A)
    st = np.maximum(np.exp(-(((d - 0.0055) / 0.0008) ** 2)), 0.0) * dash(s) * (d > 0)
    hh += 0.0008 * vnoise(np.stack([A, B_, 0 * A], 2), 90, 21)
    hh = np.where(d < 0.0004, dist - 0.004, hh)
    P = O + out_dir * hh[..., None]
    F = grid_f(nu, nv)
    n = np.cross(P[nu // 2 + 1, nv // 2] - P[nu // 2, nv // 2], P[nu // 2, nv // 2 + 1] - P[nu // 2, nv // 2])
    F = F if n @ out_dir > 0 else [f[::-1] for f in F]
    return P.reshape(-1, 3), F, dict(stitch=st.ravel()), P
