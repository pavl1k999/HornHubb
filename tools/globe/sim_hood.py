from clo import *

# капюшон откинут на спину: python sim_hood.py out.pkl coat.pkl frames bend
CO, FR, BEND = sys.argv[2], int(sys.argv[3]), float(sys.argv[4])
reset()
bd = body_obj()
collider(bd, 0.003, fr=6)
c = load(CO)
ct = add('coat', c['v'], c['f'])
collider(ct, 0.004, fr=8)
from scipy.interpolate import PchipInterpolator as PC

NU, NV = int(sys.argv[5]), int(sys.argv[6])
ph = np.linspace(-np.radians(158), np.radians(158), NU + 1)
ap = np.abs(ph)
k = PC(np.radians([0, 35, 75, 115, 158]), [1.0, 0.96, 0.80, 0.62, 0.50])(ap)
rx, ry = 0.128, PC(np.radians([0, 90, 158]), [0.118, 0.118, 0.128])(ap)
z0 = PC(np.radians([0, 60, 110, 158]), [1.566, 1.560, 1.545, 1.505])(ap)
base = np.stack([rx * np.sin(ph), 0.008 + ry * np.cos(ph), z0], 1)
rad = np.stack([np.sin(ph), np.cos(ph), 0 * ph], 1)
# сечение: кромка (сверху) → наружу и вниз → дно мешка → шов горловины
S = np.array(
    [
        (0.012, 0.150),
        (0.036, 0.168),
        (0.070, 0.156),
        (0.100, 0.116),
        (0.118, 0.060),
        (0.120, 0.002),
        (0.102, -0.044),
        (0.066, -0.064),
        (0.030, -0.052),
        (0.004, -0.022),
        (-0.004, 0.004),
    ]
)
t = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(S, axis=0), axis=1))])
v = np.linspace(0, t[-1], NV + 1)
sec = np.stack([PC(t, S[:, 0])(v), PC(t, S[:, 1])(v)], 1)
P = base[:, None] + rad[:, None] * (sec[None, :, :1] * k[:, None, None]) + np.array([0, 0, 1]) * (sec[None, :, 1:] * (0.35 + 0.65 * k)[:, None, None])
# чуть неровно, как брошенная ткань
rng = np.random.default_rng(4)
w = np.sin(np.pi * v / v[-1])[None]
P += rad[:, None] * (0.006 * w * (np.sin(ph * 5 + 0.6)[:, None] + 0.7 * np.sin(ph[:, None] * 9 + 2.0 + v[None] * 14)))[..., None]
V = P.reshape(-1, 3)
M = NV + 1
F = [[i * M + j, (i + 1) * M + j, (i + 1) * M + j + 1, i * M + j + 1] for i in range(NU) for j in range(NV)]
g = add('hood', V, F)
bm = bmesh.new()
bm.from_mesh(g.data)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(g.data)
bm.free()
# выкройка: наружная часть чуть больше — ткань провисает мягкими складками
arc = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(base, axis=0), axis=1))])
gr = 1 + 0.07 * np.sin(np.pi * np.clip(v / v[-1], 0, 1))
W = np.concatenate([np.zeros((1, M)), np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=2), 0)])
H = np.concatenate([np.zeros((NU + 1, 1)), np.cumsum(np.linalg.norm(np.diff(P, axis=1), axis=2), 1)], 1)
W = W - W[NU // 2]
rest = np.stack([W * gr[None], np.zeros_like(W), -H * 1.05], 2)
pin = np.zeros((NU + 1, M))
pin[:, -2:] = 1
pin[:, :2] = 0.55 * np.ones(2)
pin[:2] = 1
pin[-2:] = 1
print('вершин', len(V), flush=True)
out = cloth(g, pin.ravel(), rest.reshape(-1, 3), bend=BEND, frames=FR, log='hood', stiff=22, mass=0.35, press=0)
save(sys.argv[1], out, faces(g.data), nu=NU + 1, nv=M, rest=rest.reshape(-1, 3))
