#!/bin/sh
# Симуляция всей одежды: штаны → корпус куртки → рукава и капюшон (одновременно) → cloth.npz. Около минуты на 4 ядрах.
# Запуск: PY=python ./sim_all.sh   (нужны bpy==5.2.3 numpy scipy scikit-image)
cd "$(dirname "$0")" || exit 1
PY=${PY:-python}; T=$(mktemp -d)
$PY sim_pants.py "$T/PANTS.pkl" .0150 55 1.20 15 && $PY sim_coat.py "$T/COAT.pkl" "$T/PANTS.pkl" .0150 40 1.035 18 || exit 1
$PY sim_sleeve.py "$T/SL.pkl" "$T/COAT.pkl" 1 55 1.27 3.5 0 .0130 &
$PY sim_sleeve.py "$T/SR.pkl" "$T/COAT.pkl" -1 55 1.27 3.5 0 .0130 &
$PY sim_hood.py "$T/HOOD.pkl" "$T/COAT.pkl" 34 25 84 26 &
wait
$PY - "$T" <<'PY'
import pickle, sys, numpy as np
o = {}
for k in ('PANTS', 'COAT', 'SL', 'SR', 'HOOD'):
    d = pickle.load(open(f'{sys.argv[1]}/{k}.pkl', 'rb')); f = d['f']; n = np.array([len(q) for q in f], np.uint8)
    o[k + '_v'] = np.asarray(d['v'], np.float32); o[k + '_n'] = n; o[k + '_i'] = np.fromiter((i for q in f for i in q), np.uint16, int(n.sum()))
    if 'p0' in d: o[k + '_p0'] = np.asarray(d['p0'], np.float32)
np.savez_compressed('cloth.npz', **o); print('cloth.npz готов')
PY
rm -r "$T"
