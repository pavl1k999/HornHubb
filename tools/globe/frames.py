"""Рендер всех слоёв для сайта: python frames.py ПАПКА frames|table|plate|front|mask|data [от до]  — кадры поворота, стол, шар без содержимого, блики, силуэт, данные"""

import bpy, os, sys, math, json, time, numpy as np

os.environ.setdefault('SUB', '2')
os.environ.setdefault('NEED', '1')
import scene as S, globe_parts as gp, mats
from mathutils import Matrix, Vector

OUT, WHAT = os.path.abspath(sys.argv[1]), sys.argv[2]
os.makedirs(OUT, exist_ok=True)
H = 1000
# углы поворота: через 2°, а там, где шар медленно поворачивается сам, — через 1°
TURNS = sorted(set(range(-32, 33, 2)) | set(range(-10, 11)))
t0 = time.time()
sc = S.setup()
O = {}
S.interior(O)
S.base(O)
S.glass(O)
T = S.table()
G = S.lights()
cam = S.camera()
turn = bpy.data.objects.new('TURN', None)
sc.collection.objects.link(turn)
for k in S.INS:
    O[k].parent = turn


def project(P):
    """точки (n,3) → пиксели кадра H×H"""
    P = np.asarray(P, float)
    M = np.array(cam.matrix_world.inverted())
    q = P @ M[:3, :3].T + M[:3, 3]
    f = H / 2 / math.tan(S.FOV / 2)
    return np.stack([H / 2 + q[:, 0] / -q[:, 2] * f, H / 2 - q[:, 1] / -q[:, 2] * f], 1)


CROP = (222, 160, 780, 752)  # часть кадра, где бывает содержимое шара при любом повороте (x0, y0, x1, y1)


def border(x0, y0, x1, y1, w=H, h=H):
    r = sc.render
    r.use_border = r.use_crop_to_border = True
    r.border_min_x, r.border_max_x, r.border_min_y, r.border_max_y = x0 / w, x1 / w, 1 - y1 / h, 1 - y0 / h


def shoot(name):
    sc.render.filepath = f'{OUT}/{name}.png'
    bpy.ops.render.render(write_still=True)
    print(name, round(time.time() - t0), 'с', flush=True)


bpy.context.view_layer.update()
if WHAT == 'frames':
    a, b = (int(x) for x in sys.argv[3:5]) if len(sys.argv) > 4 else (TURNS[0], TURNS[-1])
    S.render_set(H, int(S.E('SPP', 112)))
    S.setup_pass('interior', O, G, T)
    border(*CROP)
    order = sorted([x for x in TURNS if a <= x <= b], key=abs)
    for x in order:
        if os.path.exists(f'{OUT}/f{x:+03d}.png') and not S.E('FORCE', 0):
            continue
        turn.rotation_euler = (0, 0, math.radians(x))
        shoot(f'f{x:+03d}')
elif WHAT == 'table':
    S.render_set(500, 256, 3.0)
    S.setup_pass('table', O, G, T)
    shoot('table')
elif WHAT == 'plate':
    S.render_set(H, int(S.E('SPP', 420)))
    S.setup_pass('plate', O, G, T)
    border(60, 0, 940, H)
    shoot('plate')
elif WHAT == 'front':
    S.render_set(H, 256)
    S.setup_pass('front', O, G, T)
    border(*CROP)
    shoot('front')
elif WHAT == 'mask':
    S.render_set(H, 64)
    S.setup_pass('plate', O, G, T)
    T.visible_camera = False
    T.visible_transmission = False
    sc.render.film_transparent = True
    sc.cycles.use_denoising = False
    m = S.simple('solid', (1, 1, 1), 1)
    O['glass'].data.materials.clear()
    O['glass'].data.materials.append(m)
    O['glass'].hide_render = False
    border(60, 0, 940, H)
    shoot('mask')
elif WHAT == 'data':
    import bmesh
    from mathutils.bvhtree import BVHTree

    dg = bpy.context.evaluated_depsgraph_get()
    V, F = [], []
    n0 = 0

    def add(v, f):
        global n0
        V.append(np.asarray(v, float))
        F.extend([[i + n0 for i in q] for q in f])
        n0 += len(v)

    def low(o, faces, inflate=0.004, vox=0):
        e = o.evaluated_get(dg)
        me = bpy.data.meshes.new_from_object(e)
        me.transform(o.matrix_world)
        q = bpy.data.objects.new('low', me)
        sc.collection.objects.link(q)
        w = q.modifiers.new('w', 'WELD')
        w.merge_threshold = 0.0008
        if vox:
            m_ = q.modifiers.new('v', 'REMESH')
            m_.mode = 'VOXEL'
            m_.voxel_size = vox
            bpy.context.view_layer.update()
            mm = bpy.data.meshes.new_from_object(q.evaluated_get(bpy.context.evaluated_depsgraph_get()))
            q.modifiers.clear()
            q.data = me = mm
        d = q.modifiers.new('d', 'DECIMATE')
        d.ratio = min(1, faces / max(1, len(me.polygons) * (2 if len(me.polygons[0].vertices) == 4 else 1)))
        d.use_collapse_triangulate = True
        bpy.context.view_layer.update()
        m2 = bpy.data.meshes.new_from_object(q.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        a = np.empty(len(m2.vertices) * 3, np.float32)
        m2.vertices.foreach_get('co', a)
        nn = np.empty(len(m2.vertices) * 3, np.float32)
        m2.vertices.foreach_get('normal', nn)
        add(a.reshape(-1, 3) + nn.reshape(-1, 3) * inflate, [list(p.vertices) for p in m2.polygons])
        bpy.data.objects.remove(q)
        print('  ', o.name, len(me.polygons), '→', len(m2.polygons))

    v, f, s = gp.snow(80, 15, 9)
    add(v, f)
    fp = O['figparts']
    for k, c in dict(coat=700, sleeveL=300, sleeveR=300, pants=900, hat=420, neck=120, hatsnow=80).items():
        low(fp[k], c)
    v, f = [np.array(x, dtype=object) if 0 else x for x in (None, None)]
    low(fp['backpack'], 360, vox=0.012)
    low(fp['hood'], 420, vox=0.010)
    for k, o in fp.items():
        if k.startswith('shoe'):
            if 'upper' in k or 'sole' in k:
                low(o, 260 if 'upper' in k else 120)
        elif k.startswith(('pocket', 'flap')):
            low(o, 40)
        elif k.startswith('cuff'):
            low(o, 60)
    for k, c in dict(
        lamp_iron=700, lamp_glass=40, lamp_snow=260, man_snow=500, man_hat=160, man_scarf=200, man_twig=90, man_carrot=20, man_cap=60
    ).items():
        low(O[k], c, 0.0035)
    for g in ('g1', 'g2', 'g3', 'g4'):
        low(O[g + '_box'], 24, 0.002)
        low(O[g + '_ribbon'], 130, 0.002, vox=0.006)
    tz = O['tree'].matrix_world.translation
    zz = np.linspace(0.03, gp.TREE_H + 0.01, 22)
    v, f = gp.lathe(np.stack([gp.tree_r(zz) * 1.05 + 0.008, zz], 1), 28)
    add(v + np.array(tz), f)
    v, f = gp.star()
    add(v * 1.12 + np.array(tz) + [0, 0, gp.STAR_Z], f)
    V = np.concatenate(V)
    tri = np.array([t for q in F for t in ([q] if len(q) == 3 else [[q[0], q[i], q[i + 1]] for i in range(1, len(q) - 1)])])
    print('упрощённая сетка: вершин', len(V), 'треугольников', len(tri))
    # карта высот сверху — куда ложится снег
    N = 112
    R = 0.75
    g = (np.arange(N) + 0.5) / N * 2 * R - R
    hm = np.zeros((N, N))
    tr = BVHTree.FromPolygons([tuple(x) for x in V], tri.tolist())
    for j, y in enumerate(g):
        for i, x in enumerate(g):
            h = tr.ray_cast(Vector((x, y, 2)), Vector((0, 0, -1)))
            hm[j, i] = h[0].z if h[0] else -0.9
    P, B, kind = O['bulbs']
    Mt = np.array(O['tree'].matrix_world)
    lamp = np.array(O['lamp'].matrix_world) @ [0, 0, 0.738, 1]
    star = np.array(tz) + [0, 0, gp.STAR_Z]
    # на оси мира сайта: x вправо, y вверх, z к зрителю
    web = lambda p: [round(float(p[0]), 4), round(float(p[2]), 4), round(float(-p[1]), 4)]
    json.dump(
        dict(
            V=[web(p) for p in V],
            I=tri.ravel().tolist(),
            hm=[round(float(x), 4) for x in hm.ravel()],
            N=N,
            R=R,
            bulbs=[[*web((Mt @ [*(p + [0, 0, -0.010]), 1])[:3]), int(k)] for p, k in zip(B, kind)],
            lamp=web(lamp),
            star=web(star),
            el=S.EL,
            fov=S.FOV,
            half=S.HALF,
            ty=S.TGT.z,
            crop=CROP,
            plate=[60, 0, 940, H],
            H=H,
            floor=gp.FLOOR,
            turns=TURNS,
        ),
        open(f'{OUT}/data.json', 'w'),
    )
    lo, hi = np.full(2, 1e9), np.full(2, -1e9)
    for x in TURNS:
        q = project((np.array(Matrix.Rotation(math.radians(x), 3, 'Z')) @ V.T).T)
        lo = np.minimum(lo, q.min(0))
        hi = np.maximum(hi, q.max(0))
    print('границы содержимого при всех поворотах', lo.round(), hi.round())
