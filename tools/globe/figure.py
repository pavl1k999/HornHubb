"""Собирает носорога: одежда из симуляции + детали + материалы. build() ставит всё в текущую сцену Blender."""

import bpy, pickle, os, tempfile, numpy as np
from mathutils import Vector
import mats, parts as pt, shoes, sdf
from mats import mk, quick_mesh, attr, noise

HERE = os.path.dirname(os.path.abspath(__file__))
_Z = None


def cloth(name):
    """одежда после симуляции (cloth.npz): вершины, грани, выкройка"""
    global _Z
    _Z = _Z or np.load(os.path.join(HERE, 'cloth.npz'))
    i, k = _Z[name + '_i'].tolist(), np.concatenate([[0], np.cumsum(_Z[name + '_n'].astype(int))])
    d = dict(v=_Z[name + '_v'], f=[i[a:b] for a, b in zip(k[:-1], k[1:])])
    if name + '_p0' in _Z:
        d['p0'] = _Z[name + '_p0']
    return d


def shoe():
    """кроссовок строится ~15 секунд — держим готовый во временной папке"""
    p = os.path.join(tempfile.gettempdir(), f'hornhub_shoe_{int(os.path.getmtime(shoes.__file__))}.pkl')
    if not os.path.exists(p):
        pickle.dump(shoes.build(), open(p, 'wb'))
    return pickle.load(open(p, 'rb'))


class NT:
    """короткая запись узлов"""

    def __init__(s, nt):
        s.nt = nt
        s.L = nt.links.new

    def m(s, op, a, b=0.0, c=None, clamp=False):
        n = s.nt.nodes.new('ShaderNodeMath')
        n.operation = op
        n.use_clamp = clamp
        for i, v in enumerate([a, b] + ([c] if c is not None else [])):
            if hasattr(v, 'links') or hasattr(v, 'is_linked'):
                s.L(v, n.inputs[i])
            else:
                n.inputs[i].default_value = v
        return n.outputs[0]

    def line(s, v, c, w):  # 1 на линии v == c, ширина w
        return s.m('SUBTRACT', 1.0, s.m('DIVIDE', s.m('ABSOLUTE', s.m('SUBTRACT', v, c)), w), clamp=True)

    def mix(s, f, a, b):
        n = s.nt.nodes.new('ShaderNodeMix')
        n.data_type = 'RGBA'
        for i, v in ((0, f), (6, a), (7, b)):
            if hasattr(v, 'is_linked'):
                s.L(v, n.inputs[i])
            else:
                n.inputs[i].default_value = v if i == 0 else (*v, 1)
        return n.outputs[2]


def fabric(
    name, col, rough, sheen=0.25, weave=900, weave_amt=0.35, blotch=0.25, seams=None, stitch_col=(0.075, 0.072, 0.07), fine=0.0004, crease=2.0
):
    m, nt, b = mk(name)
    N = NT(nt)
    L = nt.links.new
    tc = nt.nodes.new('ShaderNodeTexCoord')
    o = tc.outputs['Object']
    n1 = noise(nt, o, 7, 5, 0.6)
    n2 = noise(nt, o, 45, 4, 0.6)
    st = attr(nt, 'stitch').outputs['Fac']
    k = N.m('ADD', 1 - blotch / 2 - 0.1, N.m('ADD', N.m('MULTIPLY', n1.outputs['Fac'], blotch), N.m('MULTIPLY', n2.outputs['Fac'], 0.2)))
    base = N.mix(k, (0, 0, 0), col)
    nt.nodes[-1].clamp_factor = False
    # переплетение нитей (саржа): косые полоски + шум
    sp = nt.nodes.new('ShaderNodeSeparateXYZ')
    L(o, sp.inputs[0])
    X, Y, Z = sp.outputs
    diag = N.m('SINE', N.m('MULTIPLY', N.m('ADD', N.m('ADD', X, Y), Z), weave * 2))
    wv = noise(nt, o, weave * 1.4, 2)
    h = N.m('MULTIPLY', N.m('ADD', N.m('MULTIPLY', diag, 0.35), wv.outputs['Fac']), weave_amt)
    wr = nt.nodes.new('ShaderNodeTexNoise')
    wr.inputs['Scale'].default_value = 17
    wr.inputs['Detail'].default_value = 6
    wr.inputs['Roughness'].default_value = 0.62
    wr.inputs['Distortion'].default_value = 0.5
    L(o, wr.inputs['Vector'])
    rid = N.m('SUBTRACT', 1.0, N.m('MULTIPLY', N.m('ABSOLUTE', N.m('SUBTRACT', wr.outputs['Fac'], 0.5)), 2.6), clamp=True)
    h = N.m('ADD', h, N.m('MULTIPLY', N.m('MULTIPLY', rid, N.m('ADD', 0.3, n2.outputs['Fac'])), crease))
    if seams:
        p = nt.nodes.new('ShaderNodeSeparateXYZ')
        L(attr(nt, 'p0').outputs['Vector'], p.inputs[0])
        groove, thr = seams(N, *p.outputs)
        st = N.m('MAXIMUM', st, thr)
        h = N.m('SUBTRACT', h, N.m('MULTIPLY', groove, 5.0))
    h = N.m('ADD', h, N.m('MULTIPLY', st, 1.6))
    base = N.mix(N.m('MULTIPLY', st, 0.8), base, stitch_col)
    L(base, b.inputs['Base Color'])
    mats.bump(nt, b, h, fine, 0.8)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Sheen Weight'].default_value = sheen
    b.inputs['Sheen Roughness'].default_value = 0.45
    b.inputs['Sheen Tint'].default_value = (0.75, 0.72, 0.70, 1)
    b.inputs['Specular IOR Level'].default_value = 0.35
    return m, nt, b, N, base


def dashes(N, s, per=0.0046):
    return N.m('LESS_THAN', N.m('ABSOLUTE', N.m('SUBTRACT', N.m('FRACT', N.m('DIVIDE', s, per)), 0.5)), 0.34)


def coat_seams(N, x, y, z):
    ang = N.m('ADD', x, y)
    hem = N.line(z, 0.8745, 0.0010)
    hem2 = N.line(z, 0.8800, 0.0010)
    side = N.line(y, 0.012, 0.0016)
    ax = N.m('GREATER_THAN', N.m('ABSOLUTE', x), 0.12)
    yoke = N.m('MULTIPLY', N.line(z, 1.395, 0.0016), N.m('GREATER_THAN', y, 0.0))
    s1 = N.m('MULTIPLY', N.line(y, 0.019, 0.0010), ax)
    s2 = N.m('MULTIPLY', N.line(z, 1.388, 0.0010), N.m('GREATER_THAN', y, 0.0))
    groove = N.m('MAXIMUM', N.m('MULTIPLY', side, ax), yoke)
    groove = N.m('MAXIMUM', groove, N.m('MULTIPLY', N.line(z, 0.877, 0.005), 0.25))
    thr = N.m('MULTIPLY', N.m('MAXIMUM', hem, N.m('MULTIPLY', hem2, 0.0)), dashes(N, ang))
    thr = N.m('MAXIMUM', thr, N.m('MULTIPLY', s1, dashes(N, z)))
    thr = N.m('MAXIMUM', thr, N.m('MULTIPLY', s2, dashes(N, x)))
    return groove, thr


def pants_seams(N, x, y, z):
    ax = N.m('ABSOLUTE', x)
    cx = N.m('ADD', 0.172, N.m('MULTIPLY', z, -0.085))
    out = N.m('GREATER_THAN', ax, cx)
    low = N.m('LESS_THAN', z, 0.80)
    outer = N.m('MULTIPLY', N.line(y, 0.0, 0.0016), out)
    inner = N.m('MULTIPLY', N.m('MULTIPLY', N.line(y, 0.004, 0.0016), N.m('SUBTRACT', 1.0, out)), low)
    back = N.m('MULTIPLY', N.line(x, 0.0, 0.0016), N.m('GREATER_THAN', z, 0.76))
    groove = N.m('MAXIMUM', N.m('MAXIMUM', outer, inner), back)
    s1 = N.m('MULTIPLY', N.m('MULTIPLY', N.line(y, 0.0075, 0.0010), out), dashes(N, z))
    s2 = N.m('MULTIPLY', N.m('MULTIPLY', N.line(ax, 0.0065, 0.0010), N.m('GREATER_THAN', z, 0.76)), dashes(N, z))
    return groove, N.m('MAXIMUM', s1, s2)


def skin():
    m, nt, b = mk('skin')
    N = NT(nt)
    L = nt.links.new
    tc = nt.nodes.new('ShaderNodeTexCoord')
    n1 = noise(nt, tc.outputs['Object'], 18, 5, 0.65)
    c = N.mix(n1.outputs['Fac'], (0.040, 0.023, 0.016), (0.105, 0.060, 0.040))
    c = N.mix(N.m('MULTIPLY', attr(nt, 'fold').outputs['Fac'], 0.75), c, (0.020, 0.011, 0.008))
    c = N.mix(N.m('MULTIPLY', attr(nt, 'crack').outputs['Fac'], 0.7), c, (0.022, 0.012, 0.009))
    L(c, b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.52
    b.inputs['Subsurface Weight'].default_value = 0.05
    b.inputs['Subsurface Radius'].default_value = (0.01, 0.004, 0.002)
    mats.bump(nt, b, noise(nt, tc.outputs['Object'], 260, 4).outputs['Fac'], 0.001, 0.5)
    return m


def build(sub=2, prefix='', snow=None):
    sc = bpy.context.scene
    O = {}

    def cloth_obj(name, d, mat, p0=None, solid=0, lv=None):
        o = quick_mesh(prefix + name, d['v'], d['f'], dict(p0=p0) if p0 is not None else None, mat=mat)
        s = o.modifiers.new('s', 'SUBSURF')
        s.levels = s.render_levels = sub if lv is None else lv
        if solid:
            q = o.modifiers.new('t', 'SOLIDIFY')
            q.thickness = solid
            q.offset = -1
        O[name] = o
        return o

    coat, pants, sl, sr = cloth('COAT'), cloth('PANTS'), cloth('SL'), cloth('SR')
    jk, *_ = fabric('jacket', (0.024, 0.0225, 0.0215), 0.60, 0.22, 800, 0.30, seams=coat_seams)
    jk2, *_ = fabric('sleeve', (0.024, 0.0225, 0.0215), 0.60, 0.22, 800, 0.30)
    pn, *_ = fabric('pants', (0.0195, 0.0188, 0.0185), 0.74, 0.28, 700, 0.40, seams=pants_seams)
    pn2, *_ = fabric('pocket', (0.0195, 0.0188, 0.0185), 0.74, 0.28, 700, 0.40)
    cloth_obj('coat', coat, jk, coat['p0'], 0.0035)
    cloth_obj('sleeveL', sl, jk2, None, 0.003)
    cloth_obj('sleeveR', sr, jk2, None, 0.003)
    cloth_obj('pants', pants, pn, pants['p0'], 0)
    h = cloth('HOOD')
    cloth_obj('hood', h, jk2, None, 0.005)
    ht, *_ = fabric('hat', (0.0165, 0.016, 0.0158), 0.80, 0.30, 1000, 0.45, crease=1.0)
    V, F, A = pt.hat()
    O['hat'] = quick_mesh(prefix + 'hat', V, F, A, mat=ht)
    if snow is not None:  # снег на макушке панамы, полях, капюшоне и рюкзаке
        import globe_parts as gp

        ms = [gp.snowcap(0.088, 1.927, 0.024, 81, 90, 24, droop=0.5), gp.snowcap(0.040, 1.930, 0.030, 85, 50, 16)]
        V, F = gp.merge([(ms[0][0], ms[0][1]), (ms[1][0] + [0.025, 0.010, 0], ms[1][1])])
        q = np.radians(5.5)
        M = np.array([[1, 0, 0], [0, np.cos(q), -np.sin(q)], [0, np.sin(q), np.cos(q)]])
        c0 = np.array([0, -0.004, 1.80])
        V = (V - c0) @ M.T + c0 + [0, 0.006, 0]
        O['hatsnow'] = quick_mesh(prefix + 'hatsnow', V, F, mat=snow)
    V, F, A = pt.neck()
    O['neck'] = quick_mesh(prefix + 'neck', V, F, A, mat=skin())
    # рюкзак
    bp, nt, b, N, base = fabric('backpack', (0.0150, 0.0150, 0.0155), 0.52, 0.10, 1300, 0.45, 0.15, crease=1.3)
    L = nt.links.new
    sr_, zp, ms = (attr(nt, k).outputs['Fac'] for k in ('stripe', 'zip', 'mesh'))
    c = N.mix(sr_, base, (0.30, 0.30, 0.31))
    c = N.mix(zp, c, (0.030, 0.030, 0.032))
    c = N.mix(N.m('MULTIPLY', ms, 0.4), c, (0.006, 0.006, 0.006))
    L(c, b.inputs['Base Color'])
    r = N.m('SUBTRACT', N.m('SUBTRACT', 0.54, N.m('MULTIPLY', sr_, 0.14)), N.m('MULTIPLY', zp, 0.20))
    L(r, b.inputs['Roughness'])
    V, F, A = pt.backpack()
    O['backpack'] = quick_mesh(prefix + 'backpack', V, F, A, mat=bp)
    st, *_ = fabric('strap', (0.0150, 0.0150, 0.0155), 0.60, 0.1, 1300, 0.4, crease=0.6)
    # лямки: через плечи по поверхности куртки
    tree = pt.bvh((coat['v'], coat['f']), (sl['v'], sl['f']), (sr['v'], sr['f']))
    for s in (1, -1):
        P = sdf.bez(
            [
                (s * 0.078, 0.200, 1.520),
                (s * 0.088, 0.150, 1.545),
                (s * 0.104, 0.060, 1.540),
                (s * 0.118, -0.030, 1.520),
                (s * 0.130, -0.110, 1.440),
                (s * 0.142, -0.150, 1.320),
                (s * 0.165, -0.150, 1.200),
                (s * 0.205, -0.080, 1.120),
                (s * 0.225, 0.020, 1.095),
                (s * 0.190, 0.120, 1.085),
                (s * 0.150, 0.185, 1.080),
            ],
            14,
        )
        Q, Nn = [], []
        for p in P:
            h, n, i, d = tree.find_nearest(Vector(p))
            c0 = Vector((0, 0, p[2]))
            n = (h - Vector((0, 0, min(h.z, 1.42)))).normalized()
            Q.append(np.array(h))
            Nn.append(np.array(n))
        Q, Nn = np.array(Q), np.array(Nn)
        from scipy.ndimage import gaussian_filter1d as gf

        k = len(Q)
        w = np.interp(np.arange(k) / k, [0, 0.1, 0.55, 0.62, 1], [0.050, 0.062, 0.062, 0.026, 0.026])
        fr = pt.ss(0, 0.1, np.arange(k) / k) * pt.ss(1, 0.9, np.arange(k) / k)
        Q = gf(Q, 3, axis=0, mode='nearest') + Nn * 0.008
        V, F, A = pt.ribbon(Q, gf(Nn, 3, axis=0, mode='nearest'), w, 0.006)
        O[f'strap{s}'] = quick_mesh(prefix + f'strap{s}', V, F, A, mat=st)
    # карго-карманы на бедре: мешок и клапан с кнопками
    ptree = pt.bvh((pants['v'], pants['f']))
    mt_btn, nt, b = mk('snap')
    b.inputs['Base Color'].default_value = (0.05, 0.05, 0.052, 1)
    b.inputs['Metallic'].default_value = 0.8
    b.inputs['Roughness'].default_value = 0.35
    for s in (1, -1):
        line = sdf.LEG[s]
        at = lambda z: np.array([np.interp(z, line[::-1, 2], line[::-1, 0]), np.interp(z, line[::-1, 2], line[::-1, 1]), z])
        az = np.radians(72 if s > 0 else 78)
        od = (s * np.sin(az), np.cos(az), 0.02)
        up = at(0.80) - at(0.58)
        V, F, A, _ = pt.patch(ptree, at(0.655), od, up, 0.135, 0.180, 0.010, bulge=0.013, sag=0.55, rad=0.012)
        O[f'pocket{s}'] = quick_mesh(prefix + f'pocket{s}', V, F, A, mat=pn2)
        t2 = pt.bvh((pants['v'], pants['f']), (V, F))
        V, F, A, G = pt.patch(t2, at(0.752), od, up, 0.146, 0.062, 0.0045, nu=80, nv=44, bulge=0.004, sag=0.8, rad=0.008, smooth=6, lift=0.003)
        O[f'flap{s}'] = quick_mesh(prefix + f'flap{s}', V, F, A, mat=pn2)
        for kx in (0.24, 0.76):
            i, j = int(kx * G.shape[0]), int(0.30 * G.shape[1])
            n = np.cross(G[i + 1, j] - G[i - 1, j], G[i, j + 1] - G[i, j - 1])
            n /= np.linalg.norm(n)
            n = n if n @ np.array(od) > 0 else -n
            bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=10, radius=0.0062, location=G[i, j] + n * 0.0006)
            q = bpy.context.object
            q.scale = (1, 1, 0.42)
            q.rotation_euler = Vector(n).to_track_quat('Z', 'Y').to_euler()
            q.data.materials.append(mt_btn)
            bpy.ops.object.shade_smooth()
            O[f'btn{s}{kx}'] = q
    # манжеты штанов (резинка) и кроссовки
    rb, *_ = fabric('rib', (0.013, 0.013, 0.013), 0.88, 0.3, 700, 0.3, crease=0)
    pair = shoe()
    sm = mats.shoe_mat()
    for s, ang in ((1, 13), (-1, 17)):
        line = sdf.LEG[s]
        c = np.array([np.interp(0.18, line[::-1, 2], line[::-1, 0]), np.interp(0.18, line[::-1, 2], line[::-1, 1])])
        a = np.linspace(0, 2 * np.pi, 240, endpoint=False)
        z = np.linspace(0.210, 0.266, 16)
        r = (0.0680 + 0.0016 * np.sin(a * 46))[:, None] * (1 - 0.12 * ((z - 0.238) / 0.028) ** 2)[None]
        S = np.stack([c[0] + np.sin(a)[:, None] * r, c[1] + np.cos(a)[:, None] * r, np.broadcast_to(z, (240, 16))], 2)
        O[f'cuff{s}'] = quick_mesh(prefix + f'cuff{s}', S.reshape(-1, 3), pt.grid_f(240, 16, True, flip=True), None, mat=rb)
        # носок внутри кеда — в просвете под манжетой
        zz, rs = np.linspace(0.10, 0.25, 14), np.linspace(0.029, 0.034, 14)
        S = np.stack([c[0] + np.sin(a)[:, None] * rs, c[1] + np.cos(a)[:, None] * rs * 1.18, np.broadcast_to(zz, (240, 14))], 2)
        O[f'sock{s}'] = quick_mesh(prefix + f'sock{s}', S.reshape(-1, 3), pt.grid_f(240, 14, True, flip=True), None, mat=rb)
        q = np.radians(ang)
        R = np.array([[np.cos(q), -np.sin(q)], [np.sin(q), np.cos(q)]])

        def xf(V, s=s, c=c, R=R):  # пятка сзади (+Y), носок вперёд (−Y), носки врозь
            W = np.array(V, float) * 1.10
            xy = np.stack([W[:, 0], -(W[:, 1] - 0.066)], 1) @ R.T
            return np.stack([s * xy[:, 0] + c[0], xy[:, 1] + c[1], W[:, 2]], 1)

        for o in mats.shoe_objects([(n, v, f, mm) for n, v, f, mm in pair], sm, prefix + f'shoe{s}', xf):
            O[o.name] = o
    return O
