"""Формы тела и одежды носорога — функции расстояния (SDF) и сетка по ним. Перед фигуры — −Y, спина — +Y, метры."""

import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.spatial import cKDTree


def smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b + (a - b) * h - k * h * (1 - h)


def pc(xk, yk):
    f = PchipInterpolator(np.array(xk, float), np.array(yk, float))
    return lambda x: f(np.clip(x, xk[0], xk[-1]))


def bez(pts, n=24):
    """гладкая линия через точки (Catmull–Rom)"""
    p = np.array(pts, float)
    p = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    out = []
    for i in range(1, len(p) - 2):
        for t in np.linspace(0, 1, n, endpoint=False):
            a, b, c, d = p[i - 1], p[i], p[i + 1], p[i + 2]
            out.append(0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t**2 + (-a + 3 * b - 3 * c + d) * t**3))
    out.append(p[-2])
    return np.array(out)


def arclen(line):
    return np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])


def tube(P, line, rad):
    t = arclen(line)
    u = np.linspace(0, t[-1], max(240, len(line) * 4))
    L = np.stack([np.interp(u, t, line[:, k]) for k in range(3)], 1)
    R = np.interp(u, t, rad)
    d, i = cKDTree(L).query(P, workers=2)
    return d - R[i]


def loft(P, zk, ak, bk, ck, n=2.4):
    """тело из «сверхэллипсов» по высоте: полуширина a(z), полуглубина b(z), сдвиг центра c(z) по y"""
    z = P[:, 2]
    a, b, c = pc(zk, ak)(z), pc(zk, bk)(z), pc(zk, ck)(z)
    r = ((np.abs(P[:, 0]) / a) ** n + (np.abs(P[:, 1] - c) / b) ** n) ** (1 / n)
    return np.maximum((r - 1) * np.minimum(a, b), np.maximum(zk[0] - z, z - zk[-1]))


def lin(n, *v):
    return np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(v)), v)


# рука: плечо → локоть → запястье (кисть в боковом кармане куртки)
ARM = {
    s: bez(
        [
            (s * 0.150, 0.008, 1.478),
            (s * 0.222, 0.020, 1.420),
            (s * 0.272, 0.040, 1.315),
            (s * 0.291, 0.050, 1.190),
            (s * 0.272, -0.008, 1.070),
            (s * 0.228, -0.090, 0.975),
        ]
    )
    for s in (1, -1)
}
# ноги стоят чуть шире плеч, левая и правая не одинаковы
LEG = {
    1: bez([(0.092, 0.008, 0.93), (0.120, -0.004, 0.70), (0.143, -0.014, 0.48), (0.160, 0.006, 0.25), (0.168, 0.018, 0.07)]),
    -1: bez([(-0.092, 0.008, 0.93), (-0.124, 0.002, 0.70), (-0.150, -0.008, 0.48), (-0.168, 0.008, 0.25), (-0.176, 0.018, 0.07)]),
}


def torso(P, e=0.0):
    return loft(
        P,
        [0.76, 0.9, 1.05, 1.2, 1.32, 1.42, 1.49, 1.56, 1.80],
        np.array([0.160, 0.172, 0.168, 0.172, 0.182, 0.172, 0.135, 0.100, 0.095]) + e,
        np.array([0.118, 0.128, 0.126, 0.128, 0.130, 0.120, 0.108, 0.098, 0.096]) + e,
        [0.0, 0.0, 0.0, 0.0, 0.0, 0.004, 0.008, 0.012, 0.018],
    )


def body(P):
    d = torso(P)
    for s in (1, -1):
        d = smin(d, tube(P, ARM[s], lin(len(ARM[s]), 0.070, 0.066, 0.062, 0.054, 0.048, 0.042)), 0.03)
    for s in (1, -1):
        d = smin(d, tube(P, LEG[s], lin(len(LEG[s]), 0.094, 0.084, 0.066, 0.058, 0.046)), 0.025)
    return d


SEAM = 0.27


def seam(s):
    """плоскость проймы: точка и направление руки"""
    A = ARM[s]
    n = int(len(A) * SEAM)
    t = A[n + 1] - A[n - 1]
    return A[n], t / np.linalg.norm(t)


def coat_parts(P):
    """корпус куртки и начало рукавов — по отдельности"""
    d = loft(
        P,
        [0.80, 0.90, 1.05, 1.2, 1.32, 1.41, 1.47, 1.53, 1.60, 1.70],
        [0.250, 0.244, 0.232, 0.222, 0.220, 0.208, 0.172, 0.130, 0.112, 0.108],
        [0.170, 0.168, 0.162, 0.158, 0.156, 0.148, 0.134, 0.118, 0.108, 0.106],
        [0.0, 0.0, 0.0, 0.0, 0.0, 0.003, 0.006, 0.010, 0.014, 0.018],
    )
    t = {}
    for s in (1, -1):
        A = ARM[s]
        e, n = seam(s)
        k = int(len(A) * 0.40)
        t[s] = np.maximum(tube(P, A[:k], lin(k, 0.082, 0.093, 0.093)), (P - e) @ n - 0.016)
    return d, t


def coat(P):
    d, t = coat_parts(P)
    for s in (1, -1):
        d = smin(d, t[s], 0.04)
    return d


def pants(P):
    d = loft(P, [0.74, 0.80, 0.90, 1.00], [0.150, 0.190, 0.200, 0.196], [0.120, 0.146, 0.148, 0.142], [0.010, 0.008, 0.004, 0.0])
    legs = np.full(len(P), 1e9)
    for s in (1, -1):
        legs = np.minimum(legs, tube(P, LEG[s], lin(len(LEG[s]), 0.122, 0.120, 0.114, 0.110, 0.104)))
    return smin(d, legs, 0.03)


def mesh(f, lo, hi, h):
    from skimage.measure import marching_cubes

    ax = [np.arange(lo[i], hi[i] + h, h) for i in range(3)]
    G = np.stack(np.meshgrid(*ax, indexing='ij'), -1).reshape(-1, 3)
    v = np.pad(f(G).reshape([len(a) for a in ax]), 1, constant_values=h)  # края закрыты
    V, F, _, _ = marching_cubes(v, 0.0, spacing=(h, h, h))
    return V + np.array(lo) - h, F
