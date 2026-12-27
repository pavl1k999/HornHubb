from clo import *
from scipy.spatial import cKDTree

# рукав: python sim_sleeve.py out.pkl coat.pkl side(1|-1) frames long bend [press]
CO, S, FR, LONG, BEND = sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), float(sys.argv[5]), float(sys.argv[6])
PR = float(sys.argv[7]) if len(sys.argv) > 7 else 0
reset()
bd = body_obj()
collider(bd, 0.003, fr=3)
c = load(CO)
ct = add('coat', c['v'], c['f'])
collider(ct, 0.004, fr=3)
A = sdf.ARM[S]
n0 = int(len(A) * sdf.SEAM) - 2
line = A[n0:]
t = sdf.arclen(line)
L = t[-1]
RS = float(sys.argv[8]) if len(sys.argv) > 8 else 0.0145
NU, NV = int(0.58 / RS), int(L / RS)
v = np.linspace(0, L, NV + 1)
C = np.stack([np.interp(v, t, line[:, k]) for k in range(3)], 1)
T = np.gradient(C, axis=0)
T /= np.linalg.norm(T, axis=1)[:, None]
N = np.zeros_like(C)
a = np.array([S * 1.0, 0, 0])
N[0] = a - T[0] * (a @ T[0])
N[0] /= np.linalg.norm(N[0])
for i in range(1, len(C)):
    N[i] = N[i - 1] - T[i] * (N[i - 1] @ T[i])
    N[i] /= np.linalg.norm(N[i])
B = np.cross(T, N)
th = np.linspace(0, 2 * np.pi, NU, endpoint=False)
rad = np.interp(v / L, [0, 0.12, 0.45, 0.75, 0.93, 1], [0.088, 0.093, 0.088, 0.080, 0.058, 0.050])
P = C[:, None] + rad[:, None, None] * (np.cos(th)[None, :, None] * N[:, None] + np.sin(th)[None, :, None] * B[:, None])
# верхний край — точно по пройме куртки (чуть внутрь — получается шов)
cv = np.asarray(c['v'], float)
e, d0 = C[0], T[0]
q = cv - e
ax = q @ d0
ring = np.nonzero(
    (np.abs(ax) < 0.035) & (np.linalg.norm(q - ax[:, None] * d0, axis=1) < 0.13) & (np.linalg.norm(q - ax[:, None] * d0, axis=1) > 0.05)
)[0]
qa = np.arctan2(q[ring] @ B[0], q[ring] @ N[0])
edge = {}
from collections import Counter

cnt = Counter()
for f in c['f']:
    for i in range(len(f)):
        cnt[tuple(sorted((f[i], f[(i + 1) % len(f)])))] += 1
bnd = {i for e_, k in cnt.items() if k == 1 for i in e_}
rb = [i for i in ring if i in bnd]
qb = cv[rb] - e
ab = np.arctan2(qb @ B[0], qb @ N[0])
o = np.argsort(ab)
ab, rbp = ab[o], cv[rb][o]
ab = np.concatenate([ab - 2 * np.pi, ab, ab + 2 * np.pi])
rbp = np.concatenate([rbp] * 3)
tt = np.angle(np.exp(1j * th))
seam = np.stack([np.interp(tt, ab, rbp[:, k]) for k in range(3)], 1)
cen = seam.mean(0)
for i, w in enumerate((1, 1, 1, 0.85, 0.5, 0.2)):
    P[i] = P[i] * (1 - w) + (cen + (seam - cen) * (0.90, 0.925, 0.955, 0.99, 1.01, 1.02)[i] + d0 * (i - 2.6) * L / NV) * w
V = P.reshape(-1, 3)
F = [[i * NU + j, i * NU + (j + 1) % NU, (i + 1) * NU + (j + 1) % NU, (i + 1) * NU + j] for i in range(NV) for j in range(NU)]
if S > 0:
    pass
g = add('sleeve', V, F)
bm = bmesh.new()
bm.from_mesh(g.data)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(g.data)
bm.free()
# выкройка — прямая труба длиннее руки
slack = np.interp(v / L, [0, 0.12, 0.5, 1], [1.0, 1.04, LONG, LONG * 1.03])
rv = np.concatenate([[0], np.cumsum(np.diff(v) * (slack[1:] + slack[:-1]) / 2)])
R = np.maximum(rad, 0.056) * 1.03
wob = (np.sin(th * 2 + 1.3)[None] * 0.5 + np.sin(th * 3 - 0.7)[None] * 0.35) * np.sin(rv / rv[-1] * np.pi * 3.1 + 0.6)[:, None]
rest = np.stack(
    [
        (R[:, None] * (1 + 0.05 * wob) * np.cos(th + 0.25 * rv[:, None] / rv[-1])),
        (R[:, None] * (1 + 0.05 * wob) * np.sin(th + 0.25 * rv[:, None] / rv[-1])),
        -rv[:, None] * (1 + 0.035 * np.sin(th * 1 + 0.9)[None]),
    ],
    -1,
).reshape(-1, 3)
pin = np.zeros((NV + 1, NU))
pin[:3] = 1
pin[-2:] = 1
pin[3] = 0.4
print('вершин', len(V), 'край проймы', len(rb), flush=True)
out = cloth(g, pin.ravel(), rest, bend=BEND, frames=FR, log=f'sleeve{S}', stiff=20, mass=0.3, press=PR)
save(sys.argv[1], out, faces(g.data), rest=rest, nu=NU, nv=NV)
