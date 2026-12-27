"""Общее для симуляции ткани."""

import bpy, bmesh, math, time, pickle, sys
import numpy as np
from mathutils import Vector
import sdf


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    return bpy.context.scene


def add(name, V, F, col=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata(np.asarray(V, float).tolist(), [], F if isinstance(F, list) else F.tolist())
    me.update()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


def apply(o):
    me = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    o.modifiers.clear()
    o.data = me


def co(me):
    a = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', a)
    return a.reshape(-1, 3).astype(float)


def faces(me):
    return [list(p.vertices) for p in me.polygons]


def remesh(o, vox, smooth=5):
    m = o.modifiers.new('r', 'REMESH')
    m.mode = 'VOXEL'
    m.voxel_size = vox
    s = o.modifiers.new('s', 'SMOOTH')
    s.iterations = smooth
    s.factor = 0.5
    apply(o)


def cut(o, pred):
    P = co(o.data)
    dead = np.nonzero(pred(P))[0]
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.verts[i] for i in dead], context='VERTS')
    # самый большой кусок
    seen, best = set(), []
    for v in bm.verts:
        if v in seen:
            continue
        st, isl = [v], []
        seen.add(v)
        while st:
            a = st.pop()
            isl.append(a)
            for e in a.link_edges:
                b = e.other_vert(a)
                if b not in seen:
                    seen.add(b)
                    st.append(b)
        if len(isl) > len(best):
            best = isl
    keep = set(best)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v not in keep], context='VERTS')
    bm.to_mesh(o.data)
    bm.free()


def vg(o, name, w):
    G = o.vertex_groups.new(name=name)
    r = np.round(np.asarray(w, float), 2)
    for v in np.unique(r):
        if v > 0:
            G.add(np.nonzero(r == v)[0].tolist(), float(v), 'REPLACE')


def collider(o, thick=0.004, fr=8):
    o.modifiers.new('col', 'COLLISION')
    c = o.collision
    c.thickness_outer = thick
    c.cloth_friction = fr
    c.damping = 0.5
    c.use_culling = True


def cloth(
    o,
    pin,
    rest=None,
    bend=2.0,
    stiff=20,
    mass=0.3,
    press=0,
    quality=7,
    selfd=0.005,
    dist=0.004,
    frames=40,
    gravity=1.0,
    air=1.2,
    stir=0,
    log='',
    goal=None,
):
    """считает ткань, возвращает координаты вершин; rest — «выкройка» (координаты в покое)"""
    sc = bpy.context.scene
    sc.gravity = (0, 0, -9.81 * gravity)
    vg(o, 'pin', pin)
    o.shape_key_add(name='Basis')
    if rest is not None:
        k = o.shape_key_add(name='rest')
        k.data.foreach_set('co', np.asarray(rest, np.float32).ravel())
        k.value = 0
    cl = o.modifiers.new('cloth', 'CLOTH')
    s, c = cl.settings, cl.collision_settings
    s.quality = quality
    s.mass = mass
    s.air_damping = air
    s.tension_stiffness = s.compression_stiffness = stiff
    s.shear_stiffness = stiff * 0.5
    s.bending_stiffness = bend
    s.tension_damping = s.compression_damping = s.shear_damping = 8
    s.bending_damping = 0.8
    s.vertex_group_mass = 'pin'
    s.pin_stiffness = 1
    if rest is not None:
        s.rest_shape_key = o.data.shape_keys.key_blocks['rest']
    if press:
        s.use_pressure = True
        s.uniform_pressure_force = press
    c.use_collision = True
    c.distance_min = dist
    c.collision_quality = 3
    c.friction = 8
    c.use_self_collision = selfd > 0
    if selfd:
        c.self_distance_min = selfd
        c.self_friction = 5
    cl.point_cache.frame_start = 1
    cl.point_cache.frame_end = frames
    sc.frame_start = 1
    sc.frame_end = frames
    t0 = time.time()
    last = None
    out = None
    for f in range(1, frames + 1):
        sc.frame_set(f)
        if f % 10 == 0 or f == frames:
            e = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
            out = co(e.data)
            mv = 0 if last is None else float(np.linalg.norm(out - last, axis=1).max())
            last = out
            print(log, 'кадр', f, 'сек', round(time.time() - t0, 1), 'сдвиг за 10 кадров', round(mv, 4), flush=True)
    return out


def save(path, V, F, **kw):
    pickle.dump(dict(v=np.asarray(V, np.float32), f=F, **kw), open(path, 'wb'))


def load(path):
    return pickle.load(open(path, 'rb'))


def body_obj(vox=0.013):
    V, F = sdf.mesh(sdf.body, (-0.42, -0.24, 0.0), (0.42, 0.26, 1.82), vox)
    return add('body', V, F)


def clip(V, F, s, extra=()):
    """обрезает сетку по линии s=0 (остаётся s>0), ровный край; extra — массивы на вершинах, которые тоже интерполируются"""
    V = np.asarray(V, float)
    s = np.asarray(s, float).copy()
    s[np.abs(s) < 1e-7] = 1e-7
    new, key, FF = [], {}, []
    n = len(V)

    def mid(a, b):
        k = (a, b) if a < b else (b, a)
        if k not in key:
            t = s[k[0]] / (s[k[0]] - s[k[1]])
            key[k] = n + len(new)
            new.append((k[0], k[1], t))
        return key[k]

    for f in F:
        ins = [s[i] > 0 for i in f]
        if all(ins):
            FF.append(list(f))
            continue
        if not any(ins):
            continue
        out = []
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            if ins[i]:
                out.append(a)
            if ins[i] != ins[(i + 1) % len(f)]:
                out.append(mid(a, b))
        if len(out) >= 3:
            FF.append(out)
    if new:
        A = np.array([x[0] for x in new])
        B = np.array([x[1] for x in new])
        T = np.array([x[2] for x in new])
        ip = lambda X: np.concatenate([X, X[A] + (X[B] - X[A]) * (T[:, None] if X.ndim > 1 else T)])
        V = ip(V)
        extra = [ip(np.asarray(e, float)) for e in extra]
    used = np.unique(np.concatenate([np.array(f) for f in FF]))
    mp = np.full(len(V), -1)
    mp[used] = np.arange(len(used))
    return V[used], [[int(mp[i]) for i in f] for f in FF], [np.asarray(e)[used] for e in extra]
