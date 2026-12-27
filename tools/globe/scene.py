"""Полная сцена шара в Blender (Cycles): материалы, свет, камера.

Посмотреть: PASS=all RES=600 SPP=32 python scene.py out.png
PASS — all, interior, plate, front или table; TURN — поворот в градусах; BORDER=x0,x1,y0,y1 — часть кадра (доли);
BACK=1 — фон вместо прозрачности; SUB, NEED — подробность сеток и хвои; EXP, KEY, FILL, RIM, LAMP, TREEL, BULB, STAR — свет.
"""

import bpy, math, os, sys, numpy as np
from mathutils import Vector, Matrix
import mats, figure, globe_parts as gp
from figure import NT
from mats import mk, quick_mesh, attr, noise, bump

E = lambda k, d: float(os.environ.get(k, d))
# где что стоит: (x вправо, y вглубь), поворот, масштаб
POS = dict(
    fig=(-0.035, -0.085),
    lamp=(-0.455, 0.015),
    man=(-0.375, -0.330),
    tree=(0.375, 0.185),
    g1=(0.445, -0.150),
    g2=(0.575, -0.045),
    g3=(-0.225, 0.270),
    g4=(0.055, 0.330),
)
FIG_S, FIG_YAW = 0.585, math.radians(22)


def setup():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    fx, fy = POS['fig']
    c, s = math.cos(FIG_YAW), math.sin(FIG_YAW)
    # снег у предметов: у ног примят, у основания остального — наметён
    pads = []
    for k in (1, -1):
        L = figure.sdf.LEG[k][-1]
        x, y = L[0], L[1] - 0.09
        pads.append((fx + FIG_S * (-(x * c - y * s)), fy + FIG_S * (-(x * s + y * c)), 0.105, -0.004))
    pads += [
        (*POS['lamp'], 0.105, 0.016),
        (*POS['man'], 0.11, 0.010),
        (*POS['tree'], 0.17, 0.022),
        (*POS['g1'], 0.08, 0.008),
        (*POS['g2'], 0.09, 0.010),
        (*POS['g3'], 0.08, 0.010),
        (*POS['g4'], 0.09, 0.010),
    ]
    gp.PADS[:] = pads
    return sc


def gz(p):
    return float(gp.ground(np.array([p[0]]), np.array([p[1]]))[0])


def simple(name, col, rough, metal=0, coat=0, spec=0.5, emit=None):
    m, nt, b = mk(name)
    b.inputs['Base Color'].default_value = (*col, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    b.inputs['Coat Weight'].default_value = coat
    b.inputs['Coat Roughness'].default_value = 0.04
    b.inputs['Specular IOR Level'].default_value = spec
    if emit:
        b.inputs['Emission Color'].default_value = (*emit[0], 1)
        b.inputs['Emission Strength'].default_value = emit[1]
    return m


def snow_mat(name='snow', sss=0.014, grain=1.0, sparkle=False):
    m, nt, b = mk(name)
    N = NT(nt)
    L = nt.links.new
    tc = nt.nodes.new('ShaderNodeTexCoord')
    o = tc.outputs['Object']
    b.inputs['Base Color'].default_value = (0.86, 0.885, 0.93, 1)
    b.inputs['Roughness'].default_value = 0.62
    b.inputs['Subsurface Weight'].default_value = 0.55
    b.inputs['Subsurface Radius'].default_value = (1.0, 0.95, 0.85)
    b.inputs['Subsurface Scale'].default_value = sss
    b.inputs['Specular IOR Level'].default_value = 0.35
    n1 = noise(nt, o, 120 * grain, 5, 0.72)
    n2 = noise(nt, o, 380 * grain, 3, 0.65)
    n3 = noise(nt, o, 46 * grain, 4, 0.6)
    bump(
        nt,
        b,
        N.m('ADD', N.m('ADD', n1.outputs['Fac'], N.m('MULTIPLY', n2.outputs['Fac'], 0.55)), N.m('MULTIPLY', n3.outputs['Fac'], 1.3)),
        0.0070 / grain,
        0.9,
    )
    if sparkle:  # кристаллики: редкие грани, ловящие свет
        vo = nt.nodes.new('ShaderNodeTexVoronoi')
        vo.inputs['Scale'].default_value = 230 * grain
        L(o, vo.inputs['Vector'])
        sp = nt.nodes.new('ShaderNodeSeparateXYZ')
        L(vo.outputs['Color'], sp.inputs[0])
        gl = nt.nodes.new('ShaderNodeBsdfAnisotropic')
        gl.inputs['Roughness'].default_value = 0.16
        nm = nt.nodes.new('ShaderNodeVectorMath')
        nm.operation = 'SUBTRACT'
        L(vo.outputs['Color'], nm.inputs[0])
        nm.inputs[1].default_value = (0.5, 0.5, 0.1)
        nn = nt.nodes.new('ShaderNodeVectorMath')
        nn.operation = 'NORMALIZE'
        L(nm.outputs[0], nn.inputs[0])
        L(nn.outputs[0], gl.inputs['Normal'])
        mx = nt.nodes.new('ShaderNodeMixShader')
        f = N.m('MULTIPLY', N.m('GREATER_THAN', sp.outputs[1], 0.86), N.m('MULTIPLY', N.m('LESS_THAN', vo.outputs['Distance'], 0.34), 0.55))
        L(f, mx.inputs[0])
        L(b.outputs[0], mx.inputs[1])
        L(gl.outputs[0], mx.inputs[2])
        L(mx.outputs[0], nt.nodes['Material Output'].inputs['Surface'])
    return m


def wood_mat():
    """вишнёвое дерево под толстым лаком: тонкие горизонтальные волокна"""
    m, nt, b = mk('wood')
    N = NT(nt)
    L = nt.links.new
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sp = nt.nodes.new('ShaderNodeSeparateXYZ')
    L(tc.outputs['Object'], sp.inputs[0])
    ang = N.m('ARCTAN2', sp.outputs[0], sp.outputs[1])
    cb = nt.nodes.new('ShaderNodeCombineXYZ')
    L(N.m('MULTIPLY', N.m('COSINE', ang), 1.1), cb.inputs[0])
    L(N.m('MULTIPLY', N.m('SINE', ang), 1.1), cb.inputs[1])
    L(N.m('MULTIPLY', sp.outputs[2], 44), cb.inputs[2])
    n1 = noise(nt, cb.outputs[0], 2.6, 6, 0.62)
    n2 = noise(nt, cb.outputs[0], 9, 4, 0.6)
    k = N.m('ADD', N.m('MULTIPLY', n1.outputs['Fac'], 0.75), N.m('MULTIPLY', n2.outputs['Fac'], 0.35))
    r = nt.nodes.new('ShaderNodeValToRGB')
    r.color_ramp.elements[0].position = 0.34
    r.color_ramp.elements[0].color = (0.030, 0.0016, 0.0020, 1)
    r.color_ramp.elements[1].position = 0.80
    r.color_ramp.elements[1].color = (0.088, 0.0040, 0.0046, 1)
    L(k, r.inputs[0])
    L(r.outputs[0], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.36
    b.inputs['Coat Weight'].default_value = 1
    b.inputs['Coat Roughness'].default_value = 0.028
    b.inputs['Coat IOR'].default_value = 1.55
    return m


def brass(name='brass', rough=0.20, brushed=None):
    m, nt, b = mk(name)
    b.inputs['Base Color'].default_value = (0.74, 0.52, 0.245, 1)
    b.inputs['Metallic'].default_value = 1
    b.inputs['Roughness'].default_value = rough
    N = NT(nt)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = brushed or (6, 6, 240)
    nt.links.new(tc.outputs['Object'], mp.inputs[0])
    n = noise(nt, mp.outputs[0], 3, 3, 0.6)
    mr = N.m('ADD', rough - 0.06, N.m('MULTIPLY', n.outputs['Fac'], 0.14))
    nt.links.new(mr, b.inputs['Roughness'])
    return m


def interior(O):
    sc = bpy.context.scene
    V, F, S = gp.snow()
    O['snow'] = quick_mesh('snow', V, F, mat=snow_mat('snow'))
    # носорог: спиной к зрителю (зритель со стороны −Y, спина модели +Y → поворот на 180°)
    fig = figure.build(sub=int(E('SUB', 2)), snow=snow_mat('snowHat', 0.02, 0.9, False))
    p = POS['fig']
    root = bpy.data.objects.new('FIG', None)
    sc.collection.objects.link(root)
    for o in fig.values():
        o.parent = root
    root.scale = (FIG_S,) * 3
    root.rotation_euler = (0, 0, math.pi + FIG_YAW)
    root.location = (*p, min(gz((q[0], q[1])) for q in gp.PADS[:2]) + 0.006)
    O['fig'] = root
    O['figparts'] = fig
    # ёлка
    T = bpy.data.objects.new('TREE', None)
    sc.collection.objects.link(T)
    T.location = (*POS['tree'], gz(POS['tree']) - 0.020)
    O['tree'] = T
    nd, nt, b = mk('needle')
    N = NT(nt)
    L = nt.links.new
    c = attr(nt, 'c').outputs['Fac']
    t = attr(nt, 't').outputs['Fac']
    oi = nt.nodes.new('ShaderNodeObjectInfo')
    col = N.mix(c, (0.0075, 0.034, 0.0120), (0.036, 0.125, 0.030))
    col = N.mix(N.m('MULTIPLY', oi.outputs['Random'], 0.35), col, (0.050, 0.085, 0.022))
    col = N.mix(N.m('MULTIPLY', N.m('SUBTRACT', t, 0.35), 0.55), col, (0.085, 0.150, 0.055))
    L(col, b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.48
    b.inputs['Transmission Weight'].default_value = 0
    bark = simple('bark', (0.045, 0.025, 0.014), 0.85)
    ts = snow_mat('snowTree', 0.012, 1.6, False)
    me = []
    for k in range(5):
        f = gp.frond(k, E('NEED', 0.8))
        v, q, cc, tt = gp.needles_mesh(f)
        a = quick_mesh(f'needles{k}', v, q, dict(c=cc, t=tt), smooth=False, mat=nd)
        v, q = gp.stems_mesh(f)
        s = quick_mesh(f'stems{k}', v, q, mat=bark)
        v, q = gp.frond_snow(f, k)
        w = quick_mesh(f'fsnow{k}', v, q, mat=ts)
        me.append((a.data, s.data, w.data))
        for o in (a, s, w):
            bpy.data.objects.remove(o)
    for i, (k, M, sn) in enumerate(gp.tree_layout()):
        for j, d in enumerate(me[k]):
            if j == 2 and not sn:
                continue
            o = bpy.data.objects.new(f'fr{i}_{j}', d)
            sc.collection.objects.link(o)
            o.parent = T
            o.matrix_local = Matrix(M.tolist())
    v, q = gp.lathe([(0, -0.03), (0.022, -0.03), (0.020, 0.05), (0.014, 0.35), (0.008, 0.65), (0.003, gp.TREE_H + 0.01), (0, gp.TREE_H + 0.01)], 14)
    o = quick_mesh('trunk', v, q, mat=bark)
    o.parent = T
    P, B, kind = gp.garland()
    v, q = gp.tube_mesh(P, 0.0021)
    o = quick_mesh('wire', v, q, mat=simple('wire', (0.030, 0.020, 0.012), 0.5))
    o.parent = T
    cols = [((1, 0.53, 0.085), 4.8), ((1, 0.022, 0.010), 2.6), ((0.020, 0.16, 1), 3.4)]
    ms = [simple(f'bulb{i}', tuple(x * 0.6 for x in c), 0.16, coat=0.6, emit=(c, e * E('BULB', 1))) for i, (c, e) in enumerate(cols)]
    cap = simple('cap', (0.10, 0.075, 0.04), 0.35, 0.8)
    bv, bq = gp.lathe(
        gp.smooth_prof([(0, -0.0200), (0.0060, -0.0182), (0.0103, -0.0115), (0.0110, -0.0048), (0.0086, 0.0024), (0.0048, 0.0056)], 14), 14
    )
    cv, cq = gp.lathe([(0.0044, 0.0035), (0.0046, 0.0095), (0.0030, 0.0115), (0, 0.0120)], 10)
    O['bulbs'] = (P, B, kind)
    for i, (p, k) in enumerate(zip(B, kind)):
        for v, q, mt in ((bv, bq, ms[k]), (cv, cq, cap)):
            o = quick_mesh(f'bulb{i}', v, q, mat=mt)
            o.parent = T
            o.location = p + np.array([0, 0, -0.010])
    v, q = gp.star()
    gold = simple('star', (1.0, 0.62, 0.16), 0.26, 0.55, emit=((1, 0.56, 0.075), 1.7 * E('STAR', 1)))
    st = quick_mesh('star', v, q, smooth=False, mat=gold)
    st.parent = T
    st.location = (0, 0, gp.STAR_Z)
    st.rotation_euler = (0, 0, math.radians(8))

    def light(name, loc, col, w, r=0.02, parent=None):
        l = bpy.data.lights.new(name, 'POINT')
        l.color = col
        l.energy = w
        l.shadow_soft_size = r
        o = bpy.data.objects.new(name, l)
        sc.collection.objects.link(o)
        o.location = loc
        o.parent = parent
        o.visible_camera = False
        o.visible_transmission = False
        o.visible_glossy = False
        return o

    light('Lstar', (0, -0.075, gp.STAR_Z), (1, 0.60, 0.20), 3.2 * E('STAR', 1), 0.03, T)
    for i in range(6):
        a = -math.pi / 2 + (i - 2.5) * 0.75
        z = 0.20 + 0.09 * i
        rr = gp.tree_r(z) + 0.055
        light(f'Ltree{i}', (math.cos(a) * rr, math.sin(a) * rr, z), (1, 0.56, 0.18), 2.0 * E('TREEL', 1), 0.035, T)
    # фонарь
    LP = gp.lamp()
    G = bpy.data.objects.new('LAMP', None)
    sc.collection.objects.link(G)
    G.location = (*POS['lamp'], gz(POS['lamp']) - 0.016)
    O['lamp'] = G
    ir, nt, b = mk('iron')
    N = NT(nt)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    n1 = noise(nt, tc.outputs['Object'], 60, 5, 0.65)
    nt.links.new(N.mix(n1.outputs['Fac'], (0.016, 0.014, 0.013), (0.075, 0.056, 0.040)), b.inputs['Base Color'])
    b.inputs['Metallic'].default_value = 0.75
    b.inputs['Roughness'].default_value = 0.42
    bump(nt, b, noise(nt, tc.outputs['Object'], 170, 3).outputs['Fac'], 0.0016, 0.5)
    gls, nt, b = mk('lampglass')
    N = NT(nt)
    L = nt.links.new
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sp = nt.nodes.new('ShaderNodeSeparateXYZ')
    L(tc.outputs['Object'], sp.inputs[0])
    d = N.m('DIVIDE', N.m('ABSOLUTE', N.m('SUBTRACT', sp.outputs[2], 0.738)), 0.055)
    k = N.m('SUBTRACT', 1.0, N.m('MULTIPLY', d, 0.62), clamp=True)
    em = nt.nodes.new('ShaderNodeEmission')
    L(N.mix(k, (1, 0.36, 0.07), (1, 0.60, 0.22)), em.inputs[0])
    L(N.m('MULTIPLY', N.m('ADD', 0.9, N.m('MULTIPLY', N.m('MULTIPLY', k, k), 4.2)), E('LAMP', 1)), em.inputs[1])
    tr = nt.nodes.new('ShaderNodeBsdfTransparent')
    mx = nt.nodes.new('ShaderNodeMixShader')
    mx.inputs[0].default_value = 0.62
    L(tr.outputs[0], mx.inputs[1])
    L(em.outputs[0], mx.inputs[2])
    L(mx.outputs[0], nt.nodes['Material Output'].inputs[0])
    sm = snow_mat('snowSmall', 0.012, 1.7, False)
    for k, mt in (
        ('iron', ir),
        ('glass', gls),
        ('bulb', simple('lampbulb', (1, 0.8, 0.5), 0.3, emit=((1, 0.70, 0.34), 42 * E('LAMP', 1)))),
        ('snow', sm),
    ):
        v, q = LP[k]
        o = quick_mesh('lamp_' + k, v, q, smooth=k != 'glass', mat=mt)
        o.parent = G
        O['lamp_' + k] = o
    bpy.context.view_layer.update()
    mod = O['lamp_iron'].modifiers.new('e', 'EDGE_SPLIT')
    mod.split_angle = math.radians(38)
    light('Llamp', (0, 0, 0.742), (1, 0.58, 0.23), 26.0 * E('LAMP', 1), 0.020, G)
    light('Llamp2', (0.10, -0.14, 0.52), (1, 0.56, 0.22), 4.5 * E('LAMP', 1), 0.05, G)
    O['lamp_iron'].visible_shadow = True
    # снеговик
    SM = gp.snowman()
    G = bpy.data.objects.new('MAN', None)
    sc.collection.objects.link(G)
    G.location = (*POS['man'], gz(POS['man']) - 0.014)
    G.rotation_euler = (0, 0, math.radians(24))
    G.scale = (0.92,) * 3
    O['man'] = G
    felt = simple('felt', (0.012, 0.012, 0.014), 0.62)
    car = simple('carrot', (0.72, 0.19, 0.025), 0.5)
    red, nt, b = mk('scarf')
    N = NT(nt)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    n1 = noise(nt, tc.outputs['Object'], 210, 3)
    nt.links.new(N.mix(n1.outputs['Fac'], (0.24, 0.010, 0.012), (0.52, 0.030, 0.030)), b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.9
    b.inputs['Sheen Weight'].default_value = 0.4
    bump(nt, b, n1.outputs['Fac'], 0.0016, 0.8)
    for k, mt in (
        ('snow', sm),
        ('coal', simple('coal', (0.010, 0.010, 0.011), 0.5)),
        ('carrot', car),
        ('scarf', red),
        ('twig', simple('twig', (0.085, 0.048, 0.026), 0.85)),
        ('hat', felt),
        ('band', brass('hatband', 0.3)),
        ('cap', sm),
    ):
        v, q = SM[k]
        o = quick_mesh('man_' + k, v, q, mat=mt)
        o.parent = G
        O['man_' + k] = o
    # подарки
    paper = dict(y=(0.60, 0.33, 0.055), b=(0.012, 0.055, 0.26), r=(0.42, 0.016, 0.018))
    rib = dict(r=(0.46, 0.010, 0.014), s=(0.62, 0.63, 0.66), c=(0.66, 0.54, 0.40))
    for k, (w, d, h, c, r, rot) in dict(
        g1=(0.098, 0.092, 0.088, 'y', 'r', -14),
        g2=(0.108, 0.104, 0.128, 'b', 's', 18),
        g3=(0.092, 0.090, 0.092, 'r', 'c', 20),
        g4=(0.100, 0.095, 0.120, 'b', 's', -8),
    ).items():
        q = gp.gift(w, d, h, hash(k) % 97 if 0 else {'g1': 3, 'g2': 5, 'g3': 8, 'g4': 12}[k])
        G = bpy.data.objects.new(k, None)
        sc.collection.objects.link(G)
        G.location = (*POS[k], gz(POS[k]) - 0.010)
        G.rotation_euler = (0, 0, math.radians(rot))
        O[k] = G
        pm, nt, b = mk('paper' + k)
        b.inputs['Base Color'].default_value = (*paper[c], 1)
        b.inputs['Roughness'].default_value = 0.34
        b.inputs['Metallic'].default_value = 0.25 if c == 'y' else 0.1
        tc = nt.nodes.new('ShaderNodeTexCoord')
        bump(nt, b, noise(nt, tc.outputs['Object'], 55, 4).outputs['Fac'], 0.0022, 0.35)
        for n, mt in (('box', pm), ('ribbon', simple('rib' + k, rib[r], 0.30, 0.35)), ('snow', sm)):
            v, f = q[n]
            o = quick_mesh(f'{k}_{n}', v, f, mat=mt)
            o.parent = G
            O[f'{k}_{n}'] = o
    return O


def plaque():
    """латунная табличка: срезанные уголки, рамка, винты, гравировка HORN HUB"""
    W, H = 0.305, 0.066
    m = brass('plaque', 0.30, (240, 6, 6))
    c = 0.013
    pts = [
        (-W + c, -H),
        (W - c, -H),
        (W - c, -H + c * 0.45),
        (W, -H + c),
        (W, H - c),
        (W - c, H - c * 0.45),
        (W - c, H),
        (-W + c, H),
        (-W + c, H - c * 0.45),
        (-W, H - c),
        (-W, -H + c),
        (-W + c, -H + c * 0.45),
    ]
    cu = bpy.data.curves.new('pl', 'CURVE')
    cu.dimensions = '2D'
    cu.fill_mode = 'BOTH'
    cu.extrude = 0.0035
    cu.bevel_depth = 0.0016
    cu.bevel_resolution = 2
    s = cu.splines.new('POLY')
    s.points.add(len(pts) - 1)
    s.use_cyclic_u = True
    for p, q in zip(s.points, pts):
        p.co = (*q, 0, 1)
    ob = bpy.data.objects.new('plaque', cu)
    bpy.context.scene.collection.objects.link(ob)
    ob.data.materials.append(m)
    objs = [ob]
    dk = simple('engrave', (0.022, 0.013, 0.006), 0.55, 0.3)
    fr = bpy.data.curves.new('plf', 'CURVE')
    fr.dimensions = '3D'
    fr.bevel_depth = 0.0011
    s = fr.splines.new('POLY')
    k = 0.0085
    q = [(x - math.copysign(k, x), y - math.copysign(k, y)) for x, y in pts]
    s.points.add(len(q) - 1)
    s.use_cyclic_u = True
    for p, a in zip(s.points, q):
        p.co = (*a, 0.0050, 1)
    o = bpy.data.objects.new('plframe', fr)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(dk)
    objs.append(o)
    t = bpy.data.curves.new('txt', 'FONT')
    t.body = 'HORN HUB'
    t.align_x = 'CENTER'
    t.align_y = 'CENTER'
    t.size = 0.088
    t.extrude = 0.0008
    t.space_character = 1.06
    t.space_word = 1.05
    f = os.environ.get('FONT', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf')
    if os.path.exists(f):
        t.font = bpy.data.fonts.load(f)
    o = bpy.data.objects.new('pltext', t)
    o.location = (0, 0, 0.0046)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(dk)
    objs.append(o)
    for x in (-1, 1):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=28, ring_count=14, radius=0.0105, location=(x * (W - 0.026), 0, 0.0035))
        q = bpy.context.object
        q.scale = (1, 1, 0.5)
        q.data.materials.append(m)
        bpy.ops.object.shade_smooth()
        objs.append(q)
    # согнуть по подставке
    dg = bpy.context.evaluated_depsgraph_get()
    out = []
    for o in objs:
        me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
        me.transform(o.matrix_world)
        q = bpy.data.objects.new(o.name + '_m', me)
        bpy.context.scene.collection.objects.link(q)
        md = q.modifiers.new('sub', 'REMESH') if 0 else None
        import bmesh

        bm = bmesh.new()
        bm.from_mesh(me)
        for x in np.linspace(-W, W, 61)[1:-1]:
            g = bm.verts[:] + bm.edges[:] + bm.faces[:]
            bmesh.ops.bisect_plane(bm, geom=g, plane_co=(x, 0, 0), plane_no=(1, 0, 0))
        bm.to_mesh(me)
        bm.free()
        a = np.empty(len(me.vertices) * 3, np.float32)
        me.vertices.foreach_get('co', a)
        a = a.reshape(-1, 3)
        zc = -0.945
        z = zc + a[:, 1]
        r = gp.body_r(z) + a[:, 2] + 0.0015
        th = a[:, 0] / 0.862
        me.vertices.foreach_set('co', np.stack([np.sin(th) * r, -np.cos(th) * r, z], 1).astype(np.float32).ravel())
        me.update()
        bpy.data.objects.remove(o)
        out.append(q)
    return out


def base(O):
    w, br = wood_mat(), brass('brass', 0.17)
    v, f = gp.lathe(gp.smooth_prof(gp.BODY, 260), 320)
    O['body'] = quick_mesh('body', v, f, mat=w)
    v, f = gp.lathe(gp.smooth_prof(gp.PLINTH, 220), 320)
    O['plinth'] = quick_mesh('plinth', v, f, mat=w)
    for i, (r, z, a, b) in enumerate(gp.RINGS):
        v, f = gp.torus(r, z, a, b, 320, 24)
        O[f'ring{i}'] = quick_mesh(f'ring{i}', v, f, mat=br)
    v, f = gp.lathe([(0.755, -0.690), (0.725, -0.690), (0.715, -0.700), (0.705, -0.760), (0, -0.80)], 200)
    O['well'] = quick_mesh('well', v, f, mat=br)
    P = bpy.data.objects.new('PLAQUE', None)
    bpy.context.scene.collection.objects.link(P)
    P.rotation_euler = (0, 0, math.radians(E('PLQ', 19)))
    O['plaque'] = P
    for o in plaque():
        o.parent = P


def glass(O):
    """стеклянная сфера с толщиной; тени пропускает (иначе внутри темно)"""
    a = np.linspace(0.0008, math.pi - 0.775, 260)
    outr = np.stack([np.sin(a), np.cos(a)], 1)
    inn = outr[::-1] * 0.974
    pr = np.concatenate([outr, inn])
    v, f = gp.lathe(pr, 360)
    f = [q[::-1] for q in f] if E('GFLIP', 1) else f
    m, nt, b = mk('glass')
    L = nt.links.new
    g = nt.nodes.new('ShaderNodeBsdfGlass')
    g.inputs['IOR'].default_value = 1.47
    g.inputs['Roughness'].default_value = 0
    g.inputs['Color'].default_value = (0.985, 0.992, 1, 1)
    t = nt.nodes.new('ShaderNodeBsdfTransparent')
    lp = nt.nodes.new('ShaderNodeLightPath')
    mx = nt.nodes.new('ShaderNodeMixShader')
    ad = nt.nodes.new('ShaderNodeMath')
    ad.operation = 'MAXIMUM'
    L(lp.outputs['Is Shadow Ray'], ad.inputs[0])
    L(lp.outputs['Is Diffuse Ray'], ad.inputs[1])
    L(ad.outputs[0], mx.inputs[0])
    L(g.outputs[0], mx.inputs[1])
    L(t.outputs[0], mx.inputs[2])
    L(mx.outputs[0], nt.nodes['Material Output'].inputs[0])
    O['glass'] = quick_mesh('glass', v, f, mat=m)
    v, f = gp.lathe(np.stack([np.sin(a), np.cos(a)], 1) * 0.962, 200)
    O['liner'] = quick_mesh('liner', v, f, mat=simple('black', (0, 0, 0), 1, spec=0))


def window(name, loc, tgt, w, h, col, e, nx=0, ny=0, bar=0.05, camera=False):
    """светящееся окно с переплётом: оно отражается в стекле и лаке"""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    L = nt.links.new
    N = NT(nt)
    em = nt.nodes.new('ShaderNodeEmission')
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    em.inputs[0].default_value = (*col, 1)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sp = nt.nodes.new('ShaderNodeSeparateXYZ')
    L(tc.outputs['Generated'], sp.inputs[0])
    k = None
    for s, n, ln in ((sp.outputs[0], nx, w), (sp.outputs[1], ny, h)):
        if n:
            f = N.m('ABSOLUTE', N.m('SUBTRACT', N.m('FRACT', N.m('ADD', N.m('MULTIPLY', s, n), 0.5)), 0.5))
            q = N.m('GREATER_THAN', f, bar * n / ln / 2)
            q = N.m('MAXIMUM', q, 0.0)
            k = q if k is None else N.m('MULTIPLY', k, q)
    g = N.m('ADD', 0.72, N.m('MULTIPLY', sp.outputs[1], 0.5))
    k = g if k is None else N.m('MULTIPLY', k, g)
    L(N.m('MULTIPLY', k, e), em.inputs[1])
    L(em.outputs[0], out.inputs[0])
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)], [], [(0, 1, 2, 3)])
    me.materials.append(m)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat('Z', 'Y').to_euler()
    o.visible_camera = camera
    o.visible_transmission = False
    o.visible_shadow = False
    return o


EL, FOV = math.radians(14.3), math.radians(26)
TGT = Vector((0, 0, -0.258))
HALF = 1.362


def camera():
    sc = bpy.context.scene
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    sc.collection.objects.link(cam)
    sc.camera = cam
    D = HALF / math.tan(FOV / 2)
    d = Vector((0, -math.cos(EL), math.sin(EL)))
    cam.location = TGT + d * D
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    cam.data.sensor_fit = 'VERTICAL'
    cam.data.angle = FOV
    cam.data.clip_end = 100
    return cam


def cam_dir(x, y, z):
    """направление в осях камеры (вправо, вверх, к зрителю) → мир"""
    f = Vector((0, -math.cos(EL), math.sin(EL)))
    r = Vector((1, 0, 0))
    u = f.cross(r) * -1 if 0 else Vector((0, math.sin(EL), math.cos(EL)))
    return r * x + u * y + f * z


def lights():
    sc = bpy.context.scene
    w = bpy.data.worlds.new('w')
    sc.world = w
    w.use_nodes = True
    nt = w.node_tree
    L = nt.links.new
    N = NT(nt)
    bg = nt.nodes['Background']
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sp = nt.nodes.new('ShaderNodeSeparateXYZ')
    L(tc.outputs['Generated'], sp.inputs[0])
    r = nt.nodes.new('ShaderNodeValToRGB')
    r.color_ramp.elements[0].position = 0.30
    r.color_ramp.elements[0].color = (0.0035, 0.0075, 0.022, 1)
    r.color_ramp.elements[1].position = 0.72
    r.color_ramp.elements[1].color = (0.012, 0.026, 0.078, 1)
    L(N.m('ADD', N.m('MULTIPLY', sp.outputs[2], 0.5), 0.5), r.inputs[0])
    L(r.outputs[0], bg.inputs[0])
    bg.inputs[1].default_value = E('WORLD', 1.6)

    # куда смотрит отражение на сфере в точке (sx, sy) кадра
    def refl(sx, sy, dist):
        nz = math.sqrt(max(0, 1 - sx * sx - sy * sy))
        return cam_dir(2 * nz * sx, 2 * nz * sy, 2 * nz * nz - 1) * dist

    K = E('KEY', 1.0)
    G = {}
    G['win1'] = window('win1', refl(0.50, 0.66, 7.0), (0, 0, 0.1), 5.6, 3.6, (0.80, 0.88, 1.0), 19 * K, 4, 2, 0.20)  # большое окно справа сверху
    G['win2'] = window('win2', refl(-0.66, 0.42, 7.5), (0, 0, 0), 1.5, 5.0, (0.62, 0.76, 1.0), 6.5 * K, 0, 3, 0.14)  # узкое слева
    G['win3'] = window('win3', refl(0.90, -0.10, 6.0), (0, 0, -0.2), 1.3, 2.6, (1.0, 0.72, 0.46), 6 * K, 0, 0)  # тёплое справа
    G['win4'] = window('win4', refl(-0.86, -0.34, 6.0), (0, 0, -0.3), 1.0, 2.6, (0.80, 0.86, 1.0), 6 * K, 0, 2, 0.12)  # слева снизу
    # только для подставки: окна в лаке и отсвет на латунной табличке
    G['win5'] = window('win5', cam_dir(0.42, 0.10, 0.90) * 8.5, (0, 0, -0.9), 5.0, 2.6, (1.0, 0.93, 0.84), 1.0 * K)
    G['win6'] = window('win6', cam_dir(-0.66, -0.03, 0.75) * 7.0, (0, 0, -0.9), 1.7, 5.2, (0.88, 0.93, 1.0), 4.6 * K, 2, 3, 0.10)
    G['win7'] = window('win7', cam_dir(-0.30, -0.03, 0.95) * 7.6, (0, 0, -0.9), 0.9, 4.6, (0.92, 0.95, 1.0), 2.6 * K, 0, 3, 0.12)
    G['win8'] = window('win8', (2.7, -3.6, -0.35), (0.28, -0.82, -0.95), 3.4, 2.3, (1.0, 0.90, 0.74), 3.4 * K)
    # мягкий свет со стороны зрителя: видно спину, рюкзак, снег
    l = bpy.data.lights.new('fill', 'AREA')
    l.shape = 'DISK'
    l.size = 3.2
    l.energy = 540 * E('FILL', 1)
    l.color = (0.80, 0.88, 1.0)
    o = bpy.data.objects.new('fill', l)
    sc.collection.objects.link(o)
    o.location = (-2.6, -5.0, 3.6)
    o.rotation_euler = (Vector((0, 0, -0.2)) - o.location).to_track_quat('-Z', 'Y').to_euler()
    o.visible_glossy = False
    o.visible_camera = False
    o.visible_transmission = False
    G['fill'] = o

    def area(name, loc, tgt, size, e, col):
        l = bpy.data.lights.new(name, 'AREA')
        l.shape = 'DISK'
        l.size = size
        l.energy = e
        l.color = col
        o = bpy.data.objects.new(name, l)
        sc.collection.objects.link(o)
        o.location = loc
        o.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        o.visible_camera = o.visible_transmission = o.visible_glossy = False
        G[name] = o
        return o

    area('fillB', (-2.6, -5.0, 3.6), (0, 0, -0.8), 3.2, 700, (1.0, 0.90, 0.84))
    area('tabA', (-2.4, 3.0, 5.5), (-1.6, 9.5, 1.2), 5.0, 1500, (0.86, 0.92, 1.0))
    area('tabB', (0.5, -4.0, 6.0), (0, 1.5, -1.2), 4.0, 190, (0.80, 0.88, 1.0))  # свечение фона и мягкий свет стола
    G['tabC'] = window('tabC', (-1.55, 3.2, -0.35), (0, -1, -0.9), 0.55, 0.9, (0.72, 0.84, 1.0), 0.13 * K)
    G['tabD'] = window('tabD', (1.75, 3.2, -0.30), (0, -1, -0.9), 0.70, 0.9, (0.86, 0.88, 1.0), 0.14 * K)
    # свет позади шара: тонкий яркий ободок по краю стекла
    G['edgeL'] = window('edgeL', cam_dir(-0.50, 0.06, -0.86) * 8, (0, 0, 0), 0.55, 6.0, (0.80, 0.90, 1.0), 5.5 * K)
    G['edgeR'] = window('edgeR', cam_dir(0.53, 0.0, -0.85) * 8, (0, 0, 0), 0.50, 6.0, (1.0, 0.90, 0.78), 5.0 * K)
    G['edgeT'] = window('edgeT', cam_dir(-0.04, 0.57, -0.82) * 8, (0, 0, 0), 5.0, 0.42, (0.84, 0.92, 1.0), 5.0 * K)

    # контровой свет — только для того, что внутри: рисует складки куртки, рюкзак, плечи (как на фото в студии)
    def rim(name, loc, tgt, size, e, col):
        l = bpy.data.lights.new(name, 'AREA')
        l.shape = 'DISK'
        l.size = size
        l.energy = e * E('RIM', 1)
        l.color = col
        o = bpy.data.objects.new(name, l)
        sc.collection.objects.link(o)
        o.location = loc
        o.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        o.visible_glossy = True
        o.visible_camera = False
        o.visible_transmission = False
        G[name] = o

    rim('rimL', (-2.3, -0.15, 0.55), (-0.05, -0.1, 0.0), 0.9, 34, (1.0, 0.66, 0.36))
    rim('rimR', (2.2, 0.75, 0.75), (-0.05, -0.1, 0.05), 0.9, 30, (1.0, 0.70, 0.42))
    rim('rimT', (0.5, 2.2, 2.6), (0, 0, 0.1), 1.4, 46, (0.74, 0.85, 1.0))
    rim('rimS', (-1.05, -1.25, 0.05), (-0.05, -0.12, -0.46), 0.5, 7.0, (0.96, 0.97, 1.0))  # только на кеды: видно накладки
    return G


def table():
    t = np.linspace(0, np.pi / 2, 24)
    pr = [(-14, 0), (5, 0)] + [(5 + 6 * np.sin(a), 6 * (1 - np.cos(a))) for a in t[1:]] + [(11, 16)]
    xs = (-40, 40)  # пол плавно переходит в фон — без линии горизонта
    V = [(x, y, gp.FLOOR + z) for x in xs for y, z in pr]
    n = len(pr)
    o = quick_mesh('table', V, [[i, n + i, n + i + 1, i + 1][::-1] for i in range(n - 1)])
    m, nt, b = mk('table')
    b.inputs['Base Color'].default_value = (0.0135, 0.0200, 0.0520, 1)
    b.inputs['Roughness'].default_value = 0.40
    b.inputs['Specular IOR Level'].default_value = 0.42
    o.data.materials.append(m)
    o.name = 'table'
    return o


def render_set(res, spp, aspect=1.0):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    c = sc.cycles
    c.samples = spp
    c.use_denoising = True
    c.denoiser = 'OPENIMAGEDENOISE'
    c.max_bounces = 10
    c.diffuse_bounces = 3
    c.glossy_bounces = 4
    c.transmission_bounces = 8
    c.transparent_max_bounces = 12
    c.caustics_reflective = False
    c.caustics_refractive = False
    c.sample_clamp_indirect = 4
    c.use_adaptive_sampling = True
    c.adaptive_threshold = 0.02
    sc.render.use_persistent_data = True
    sc.render.resolution_y = res
    sc.render.resolution_x = int(res * aspect)
    sc.view_settings.view_transform = 'AgX'
    sc.view_settings.look = os.environ.get('LOOK', 'AgX - Punchy')
    sc.view_settings.exposure = E('EXP', 0.35)
    sc.render.image_settings.file_format = 'PNG'


INS = ('snow', 'fig', 'tree', 'lamp', 'man', 'g1', 'g2', 'g3', 'g4')
BASE = ('body', 'plinth', 'ring0', 'ring1', 'well', 'plaque')


def fam(objs):
    return [q for o in objs for q in [o, *o.children_recursive]]


def link(O, G, T):
    """какая лампа что освещает: окна для лака и латуни не отражаются в стекле, свет стола — только на столе"""
    C = {}
    for n, objs in dict(
        base=[O[k] for k in BASE],
        ins=[O[k] for k in INS if k in O],
        tab=[T],
        glass=[O[k] for k in ('glass', 'liner') if k in O],
        shoe=[o for k, o in O['figparts'].items() if k.startswith('shoe')],
    ).items():
        c = bpy.data.collections.new('L_' + n)
        C[n] = [q for q in fam(objs) if q.type == 'MESH']
    for g, to in dict(
        win1='base ins glass',
        win2='base ins glass',
        win3='base glass',
        win4='base glass',
        win5='base',
        win6='base',
        win7='base',
        win8='base',
        fill='ins',
        fillB='base',
        rimL='ins',
        rimR='ins',
        rimT='ins',
        rimS='shoe',
        edgeL='glass',
        edgeR='glass',
        edgeT='glass',
        tabA='tab',
        tabB='tab',
        tabC='tab',
        tabD='tab',
    ).items():
        c = bpy.data.collections.new('R_' + g)
        for n in to.split():
            for q in C[n]:
                c.objects.link(q)
        G[g].light_linking.receiver_collection = c


def setup_pass(kind, O, G, T):
    """interior — всё внутри на прозрачном фоне; plate — стол, подставка и пустое стекло; front — блики переднего стекла; table — один стол; all — всё вместе"""
    sc = bpy.context.scene
    ins, bs = fam([O[k] for k in INS if k in O]), fam([O[k] for k in BASE])
    gl = O['glass']
    link(O, G, T)

    def cam_(objs, on, tr=None):
        for q in objs:
            q.visible_camera = on and q.type != 'LIGHT'
            if tr is not None:
                q.visible_transmission = tr

    O['liner'].hide_render = kind != 'front'
    gl.hide_render = kind in ('interior', 'table')
    if kind == 'interior':
        sc.render.film_transparent = True
        cam_([T], False)
        for q in bs:
            q.is_holdout = True
    if kind == 'plate':
        cam_(ins, False, False)
        for q in ins:
            q.visible_glossy = False  # сугроб и ёлка не двоятся в стекле
    if kind == 'table':
        cam_(ins + bs, False)
    if kind in ('table', 'plate'):  # тёмные «спины» окон не отражаются в столе
        for k, g in G.items():
            if kind == 'table' and k.startswith(('win', 'edge')):
                g.hide_render = True
    if kind == 'front':
        cam_(ins + bs + [T], False, False)
        for q in ins + [T]:
            q.visible_glossy = False


if __name__ == '__main__':
    import time

    t0 = time.time()
    sc = setup()
    O = {}
    kind = os.environ.get('PASS', 'all')
    interior(O)
    base(O)
    glass(O)
    T = table()
    G = lights()
    camera()
    render_set(int(E('RES', 700)), int(E('SPP', 48)), E('ASP', 1))
    setup_pass(kind, O, G, T)
    print('готово к рендеру', round(time.time() - t0, 1), flush=True)
    bd = os.environ.get('BORDER')
    if bd:
        r = sc.render
        r.use_border = r.use_crop_to_border = True
        r.border_min_x, r.border_max_x, r.border_min_y, r.border_max_y = map(float, bd.split(','))
    if E('TURN', 0):
        for k in INS:
            O[k].matrix_world = Matrix.Rotation(math.radians(E('TURN', 0)), 4, 'Z') @ O[k].matrix_world
    if kind == 'interior' and os.environ.get('BACK') == '1':
        sc.render.film_transparent = False  # для просмотра — на тёмно-синем
    sc.render.filepath = os.path.abspath(sys.argv[1])
    bpy.ops.render.render(write_still=True)
    print('рендер', round(time.time() - t0, 1), flush=True)
