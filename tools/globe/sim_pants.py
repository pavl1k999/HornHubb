from clo import *

VOX, FR, LONG, BEND = float(sys.argv[2]), int(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5])
reset()
bd = body_obj()
collider(bd, fr=1.0)
V, F = sdf.mesh(sdf.pants, (-0.36, -0.24, -0.06), (0.36, 0.24, 1.10), 0.010)
g = add('pants', V, F)
remesh(g, VOX, 28)
CUFF = 0.238
cut(g, lambda P: (P[:, 2] > 0.965) | (P[:, 2] < CUFF))
P = co(g.data)
z = P[:, 2]
top = 0.93
# выкройка длиннее ног, особенно ниже колена: лишняя длина ложится складками над манжетой
zz = np.linspace(top, CUFF, 200)
mul = np.interp(zz, [CUFF, 0.30, 0.50, 0.62, top], [LONG * 1.10, LONG * 1.05, 1.0 + (LONG - 1) * 0.55, 1.05, 1.02])
dn = np.concatenate([[0], np.cumsum(-np.diff(zz) * (mul[1:] + mul[:-1]) / 2)])
rest = P.copy()
rest[:, 2] = np.where(z < top, top - np.interp(-z, -zz, dn), z)
start = P.copy()
pin = np.zeros(len(P))
pin[z > 0.935] = 1
for s in (1, -1):
    L = sdf.LEG[s]
    m = (P[:, 0] * s > 0) & (z < 0.74)
    cx = np.interp(z[m], L[::-1, 2], L[::-1, 0])
    cy = np.interp(z[m], L[::-1, 2], L[::-1, 1])
    w = np.interp(z[m], [CUFF, 0.35, 0.7], [1.10, 1.06, 1.0])
    rest[m, 0] = cx + (P[m, 0] - cx) * w
    rest[m, 1] = cy + (P[m, 1] - cy) * w
    m = (P[:, 0] * s > 0) & (z < CUFF + 0.02)
    cx = np.interp(z[m], L[::-1, 2], L[::-1, 0])
    cy = np.interp(z[m], L[::-1, 2], L[::-1, 1])
    r = np.hypot(P[m, 0] - cx, P[m, 1] - cy)
    q = 0.070 / np.maximum(r, 1e-3)
    start[m, 0] = cx + (P[m, 0] - cx) * q
    start[m, 1] = cy + (P[m, 1] - cy) * q
    pin[m] = 1
g.data.vertices.foreach_set('co', start.astype(np.float32).ravel())
g.data.update()
print('вершин', len(P), flush=True)
out = cloth(g, pin, rest, bend=BEND, frames=FR, log='pants', stiff=16, mass=0.40, selfd=0.006, air=1.0)
save(sys.argv[1], out, faces(g.data), rest=rest, p0=P)
