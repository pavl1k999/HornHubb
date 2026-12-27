"""Материалы Cycles: кожа, резина, ткань… Цвет и шероховатость деталей — из атрибутов вершин."""

import bpy, numpy as np


def mk(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    return m, nt, b


def quick_mesh(name, V, F, attrs=None, smooth=True, mat=None):
    """сетка из numpy; F — (n,4) или список разной длины"""
    me = bpy.data.meshes.new(name)
    V = np.asarray(V, np.float32)
    ln = np.array([len(f) for f in F], np.int32)
    lp = np.fromiter((i for f in F for i in f), np.int32, int(ln.sum()))
    me.vertices.add(len(V))
    me.vertices.foreach_set('co', V.ravel())
    me.loops.add(len(lp))
    me.loops.foreach_set('vertex_index', lp)
    me.polygons.add(len(ln))
    me.polygons.foreach_set('loop_start', np.concatenate([[0], np.cumsum(ln)[:-1]]).astype(np.int32))
    me.polygons.foreach_set('loop_total', ln)
    me.polygons.foreach_set('use_smooth', np.full(len(ln), smooth))
    for k, a in (attrs or {}).items():
        a = np.asarray(a, np.float32)
        if a.ndim == 1:
            me.attributes.new(k, 'FLOAT', 'POINT').data.foreach_set('value', a)
        elif a.shape[1] == 3:
            me.attributes.new(k, 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', a.ravel())
    me.update(calc_edges=True)
    me.validate()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    if mat:
        me.materials.append(mat)
    return o


def attr(nt, name):
    n = nt.nodes.new('ShaderNodeAttribute')
    n.attribute_name = name
    return n


def bump(nt, b, height, dist=0.001, strength=1.0, prev=None):
    n = nt.nodes.new('ShaderNodeBump')
    n.inputs['Distance'].default_value = dist
    n.inputs['Strength'].default_value = strength
    nt.links.new(height, n.inputs['Height'])
    if prev:
        nt.links.new(prev.outputs[0], n.inputs['Normal'])
    nt.links.new(n.outputs[0], b.inputs['Normal'])
    return n


def noise(nt, vec, scale, detail=3, rough=0.55):
    n = nt.nodes.new('ShaderNodeTexNoise')
    n.inputs['Scale'].default_value = scale
    n.inputs['Detail'].default_value = detail
    n.inputs['Roughness'].default_value = rough
    nt.links.new(vec, n.inputs['Vector'])
    return n


# цвет (линейный) и шероховатость частей кроссовка
SHOE = {0: (.030, .55), 1: (.030, .55), 2: (.0062, .22), 3: (.0085, .27), 4: (.012, .90), 5: (.30, .70), 6: (.002, .95), 7: (.011, .85), 8: (.080, .42), 9: (.012, .62), 10: (.006, .8)}


def shoe_mat():
    m, nt, b = mk('shoe')
    L = nt.links.new
    c = attr(nt, 'col')
    r = attr(nt, 'rgh')
    lea = attr(nt, 'lea')
    tc = nt.nodes.new('ShaderNodeTexCoord')
    rgb = nt.nodes.new('ShaderNodeCombineColor')
    [L(c.outputs['Fac'], rgb.inputs[i]) for i in range(3)]
    L(rgb.outputs[0], b.inputs['Base Color'])
    n2 = noise(nt, tc.outputs['Object'], 60, 4)
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['To Min'].default_value = -0.07
    mr.inputs['To Max'].default_value = 0.07
    L(n2.outputs['Fac'], mr.inputs['Value'])
    ad = nt.nodes.new('ShaderNodeMath')
    L(r.outputs['Fac'], ad.inputs[0])
    L(mr.outputs[0], ad.inputs[1])
    L(ad.outputs[0], b.inputs['Roughness'])
    vo = nt.nodes.new('ShaderNodeTexVoronoi')
    vo.feature = 'SMOOTH_F1'
    vo.inputs['Scale'].default_value = 780
    vo.inputs['Smoothness'].default_value = 0.6
    L(tc.outputs['Object'], vo.inputs['Vector'])
    mu = nt.nodes.new('ShaderNodeMath')
    mu.operation = 'MULTIPLY'
    L(vo.outputs['Distance'], mu.inputs[0])
    L(lea.outputs['Fac'], mu.inputs[1])
    bump(nt, b, mu.outputs[0], 0.0005, 0.32)
    b.inputs['Specular IOR Level'].default_value = 0.55
    return m


def shoe_objects(parts, mat, name='shoe', xf=None):
    obs = []
    for nm, V, F, M in parts:
        col = np.array([SHOE[i][0] for i in range(11)])[M]
        rg = np.array([SHOE[i][1] for i in range(11)])[M]
        lea = np.array([1, 1.1, 0.9, 0.8, 0.3, 0, 0, 0.2, 0.5, 0.5, 0])[M]
        obs.append(quick_mesh(f'{name}-{nm}', V if xf is None else xf(V), F, dict(col=col, rgh=rg, lea=lea), mat=mat))
    return obs
