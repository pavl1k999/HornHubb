from clo import *
from scipy.spatial import cKDTree

# корпус куртки: python sim_coat.py out.pkl pants.pkl voxel frames long bend
PT, VOX, FR, LONG, BEND = sys.argv[2], float(sys.argv[3]), int(sys.argv[4]), float(sys.argv[5]), float(sys.argv[6])
reset()
bd = body_obj()
collider(bd, fr=4)
p = load(PT)
po = add('pants', p['v'], p['f'])
collider(po, 0.004, fr=2)
V, F = sdf.mesh(sdf.coat, (-0.40, -0.26, 0.70), (0.40, 0.28, 1.76), 0.010)
g = add('coat', V, F)
remesh(g, VOX, 28)


def armhole(P):
    """> 0 — дальше плоскости проймы (там начинается рукав); бок куртки не трогаем"""
    d = np.full(len(P), -1.0)
    for s in (1, -1):
        e, t = sdf.seam(s)
        q = P - e
        ax = q @ t
        r = np.linalg.norm(q - ax[:, None] * t, axis=1)
        m = (np.abs(ax) < 0.035) & (r < 0.112) & (P[:, 0] * s > 0.10)
        d = np.where(m, ax, d)
    return d


cut(g, lambda P: (P[:, 2] < 0.835) | (P[:, 2] > 1.575) | (armhole(P) > 0.010))
P = co(g.data)
z = P[:, 2]
ah = armhole(P)
rest = P.copy()
top = 1.50
rest[:, 2] = np.where(z < top, top - (top - z) * LONG, z)
k = np.interp(z, [0.84, 1.0, 1.3], [1.03, 1.02, 1.02])
rest[:, 0] *= k
rest[:, 1] *= k
pin = np.zeros(len(P))
pin[z > 1.545] = 1
pin[ah > -0.012] = 0.9
print('вершин', len(P), flush=True)
out = cloth(g, pin, rest, bend=BEND, frames=FR, log='coat', stiff=20, mass=0.35)
V, F, (P0, ah) = clip(out, faces(g.data), P[:, 2] - 0.85, (P, ah))  # ровный низ
V, F, (P0, ah) = clip(V, F, 1.565 - P0[:, 2], (P0, ah))  # горловина
V, F, (P0, ah) = clip(V, F, -ah, (P0, ah))  # проймы
save(sys.argv[1], V, F, p0=P0)
