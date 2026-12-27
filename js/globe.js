/* ==========================================================
   HORN HUB — новогодний снежный шар с носорогом.

   Всё, что внутри шара, — 3D-модель из Blender, отрендеренная с настоящим светом под каждым углом
   поворота (tools/globe). Здесь эти кадры превращаются в живую сцену: шар крутится плавно (между кадрами
   картинка сдвигается по глубине каждой точки), внутри летает снег с физикой, мерцают лампочки, фонарь и звезда,
   искрится сугроб. Снежинки правильно пролетают перед носорогом и за ним, ложатся на панаму, плечи, фонарь и ёлку.
   Встряхнуть — нажать на шар, покрутить — пальцем вбок. Лицо не показываем: поворот ограничен.

   Библиотек нет — чистый WebGL 2. Данные — models/globe-avif.bin или globe-webp.bin (одно и то же, AVIF легче).
   Оси: x — вправо, y — вверх, z — к зрителю; радиус стекла — 1, центр шара — начало координат.
   ========================================================== */

const STARS = 190, DOTS = 540, FLAKES = STARS + DOTS;   // кристаллики и крупинки
const GLINTS = 260;                                     // искры на снегу
const GLASS_R = 0.94;                                   // дальше снежинки не летят
const IDLE_TURN = 0.17;                                 // рад: шар сам слегка поворачивается
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// картинка 2×2 в AVIF: умеет ли телефон такой формат (он вдвое легче WebP)
const AVIF_TEST = 'data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAJQAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAgAAAAIAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAALW1kYXQSAAoIGAA2iAhoNCAyFxxHh4Xd0000wsAAAJA1jjx+vgy3aCZK';

/* ── загрузка: один файл, внутри — описание и картинки по порядку; показываем, как только пришли первые ── */
const loadImage = async (bytes, type) => {
  const img = new Image(), url = URL.createObjectURL(new Blob([bytes], { type }));
  img.src = url;
  try { await img.decode(); } finally { URL.revokeObjectURL(url); }
  return img;
};
const avifOk = () => { const i = new Image(); i.src = AVIF_TEST; return i.decode().then(() => i.width === 2, () => false); };

/** Читает файл по мере загрузки; onPart(имя, байты, описание) — для каждой готовой части. */
async function readPack(url, onPart, alive) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`globe ${res.status}`);
  let buf = new Uint8Array(0), meta = null, base = 0, next = 0;
  const take = async (chunk) => {
    const b = new Uint8Array(buf.length + chunk.length); b.set(buf); b.set(chunk, buf.length); buf = b;
    if (!meta) {
      if (buf.length < 8) return;
      const n = new DataView(buf.buffer).getUint32(4, true);
      if (buf.length < 8 + n) return;
      meta = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + n))); base = 8 + n;
    }
    while (next < meta.parts.length) {
      const [name, off, len] = meta.parts[next];
      if (buf.length < base + off + len) break;
      next++;
      await onPart(name, buf.slice(base + off, base + off + len), meta);
      if (!alive()) return;
    }
  };
  if (res.body?.getReader) {
    const rd = res.body.getReader();
    for (;;) { const { done, value } = await rd.read(); if (done || !alive()) break; await take(value); }
  } else await take(new Uint8Array(await res.arrayBuffer()));
  if (alive() && (!meta || next < meta.parts.length)) throw new Error('globe: файл пришёл не целиком');
}

/* ── шейдеры ──────────────────────────────────────────────── */
// Кадр: квадрат со стороной «высота сцены», координаты n от −1 до 1 (y вверх), центр кадра — там, куда смотрит камера.
const COMMON = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;   // глубине нужна полная точность: по умолчанию на телефонах — низкая
uniform vec4 uCam;    // tan(поля зрения / 2), расстояние до цели, cos и sin наклона камеры
uniform float uTy;    // высота цели
uniform vec3 uView;   // сдвиг шара по ширине, 1 / соотношение сторон, наклон при встряске
uniform float uFoot;  // где на кадре низ подставки — вокруг него шар качается
vec3 toView(vec3 p) { p.y -= uTy; return vec3(p.x, p.y * uCam.z - p.z * uCam.w, uCam.y - p.y * uCam.w - p.z * uCam.z); } // x, y, расстояние
vec2 toFrame(vec3 p) { vec3 v = toView(p); return v.xy / (v.z * uCam.x); }
vec3 spin(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x * c + p.z * s, p.y, p.z * c - p.x * s); }
vec4 toScreen(vec2 n, float rock) {
  float a = uView.z * rock, c = cos(a), s = sin(a); vec2 q = n - vec2(0.0, uFoot);
  q = vec2(q.x * c - q.y * s, q.x * s + q.y * c) + vec2(0.0, uFoot);
  return vec4(q.x * uView.y + uView.x, q.y, 0.0, 1.0);
}
float farAt(sampler2D d, vec2 n) { float z = texture(d, n * 0.5 + 0.5).r; return z >= 1.0 ? 1e3 : 24.0 / (10.0 - z * 7.6); } // 2.4…10
`;
const V_MESH = `${COMMON} layout(location = 0) in vec3 aPos; uniform float uTurn;
void main() { vec3 v = toView(spin(aPos, uTurn)); gl_Position = vec4(v.xy / uCam.x, (v.z * 12.4 - 48.0) / 7.6, v.z); }`; // глубина 2.4…10 — как в farAt
const F_MESH = `#version 300 es
precision lowp float; out vec4 o; void main() { o = vec4(1.0); }`;

const V_QUAD = `${COMMON} layout(location = 0) in vec2 aPos; uniform vec4 uRect; uniform float uRock; out vec2 vN;
void main() { vN = mix(uRect.xy, uRect.zw, aPos); gl_Position = toScreen(vN, uRock); }`;
const NOISE = `float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }`;
const F_TABLE = `${COMMON} ${NOISE} in vec2 vN; uniform sampler2D uTable; uniform float uTableAspect; out vec4 o;
void main() {
  vec3 c = texture(uTable, vec2(0.5 + vN.x / (2.0 * uTableAspect), 0.5 - 0.5 * vN.y)).rgb;
  o = vec4(c + (hash(gl_FragCoord.xy) - 0.5) / 160.0, 1.0);   // лёгкое зерно — без «ступенек» на тёмном фоне
}`;
const F_GLOBE = `${COMMON} ${NOISE} in vec2 vN;
uniform sampler2D uPlate, uA, uB, uFront, uDepth, uDepthA, uDepthB; uniform vec4 uPlateBox, uCrop; uniform float uMix, uTurn, uTa, uTb; out vec4 o;
vec2 box(vec2 n, vec4 b) { return (vec2(0.5 + 0.5 * n.x, 0.5 - 0.5 * n.y) - b.xy) / (b.zw - b.xy); }
vec4 frame(sampler2D t, vec2 n) { vec2 q = box(n, uCrop); vec2 i = step(vec2(0.0), q) * step(q, vec2(1.0)); return texture(t, q) * i.x * i.y; }
void main() {
  vec4 plate = texture(uPlate, box(vN, uPlateBox));
  float w = farAt(uDepth, vN), wa = 900.0, wb = 900.0; vec2 na = vN, nb = vN;
  if (w < 100.0) {                                     // точка сцены под этим пикселем → где она на соседних кадрах
    vec2 e = vN * w * uCam.x; float k = uCam.y - w;
    vec3 p = vec3(e.x, uTy + e.y * uCam.z + k * uCam.w, k * uCam.z - e.y * uCam.w);
    vec3 a = toView(spin(p, uTa - uTurn)), b = toView(spin(p, uTb - uTurn));
    na = a.xy / (a.z * uCam.x); nb = b.xy / (b.z * uCam.x); wa = a.z; wb = b.z;
  }
  // на каком из двух кадров эта точка не заслонена другим предметом — тот и берём (иначе у краёв двоится)
  float ka = (1.0 - uMix) * smoothstep(-0.07, -0.035, farAt(uDepthA, na) - wa), kb = uMix * smoothstep(-0.07, -0.035, farAt(uDepthB, nb) - wb);
  if (ka + kb < 0.02) { ka = 1.0 - uMix; kb = uMix; }
  vec4 c = (frame(uA, na) * ka + frame(uB, nb) * kb) / (ka + kb);
  vec3 shine = texture(uFront, box(vN, uCrop)).rgb;     // блики переднего стекла поверх того, что внутри
  vec3 rgb = plate.rgb * (1.0 - c.a) + c.rgb + shine * c.a * (1.0 - c.rgb);
  o = vec4(rgb + (hash(gl_FragCoord.xy) - 0.5) / 200.0 * plate.a, max(plate.a, c.a));
}`;

const V_FLAKE = `${COMMON} layout(location = 0) in vec2 aPos; layout(location = 1) in vec3 iPos; layout(location = 2) in vec4 iData; layout(location = 3) in vec2 iMore;
uniform float uTurn; uniform vec3 uLamp, uStar; out vec2 vUv, vN; out float vW, vA; out vec3 vC; flat out float vStar;
void main() { // iData: угол, размер, узор (−1 — крупинка), переворот; iMore: прозрачность, яркость
  vec3 p = spin(iPos, uTurn), v = toView(p); float c = cos(iData.x), s = sin(iData.x); vec2 q = (aPos - 0.5) * 2.0; vec2 e = q;
  vStar = step(0.0, iData.z); if (vStar > 0.5) e.x *= mix(0.32, 1.0, abs(iData.w));
  e = vec2(e.x * c - e.y * s, e.x * s + e.y * c) * iData.y; vN = (v.xy + e) / (v.z * uCam.x); gl_Position = toScreen(vN, 1.0); vW = v.z;
  vUv = vStar > 0.5 ? (aPos + vec2(mod(iData.z, 4.0), floor(iData.z / 4.0))) / vec2(4.0, 2.0) : q;
  float l = 0.16 / (0.02 + dot(iPos - uLamp, iPos - uLamp) * 3.4) + 0.07 / (0.02 + dot(iPos - uStar, iPos - uStar) * 3.4);
  vC = mix(vec3(0.86, 0.92, 1.0), vec3(1.0, 0.80, 0.52), clamp(l * 0.34, 0.0, 0.75)) * iMore.y; vA = iMore.x;
}`;
const F_FLAKE = `${COMMON} in vec2 vUv, vN; in float vW, vA; in vec3 vC; flat in float vStar; uniform sampler2D uAtlas, uDepth, uPlate; uniform vec4 uPlateBox; out vec4 o;
void main() {
  float a = vStar > 0.5 ? texture(uAtlas, vUv).r : smoothstep(1.0, 0.35, length(vUv));
  a *= vA * smoothstep(-0.02, 0.012, farAt(uDepth, vN) + 0.012 - vW);          // за носорогом и ёлкой не видно
  vec3 g = texture(uPlate, (vec2(0.5 + 0.5 * vN.x, 0.5 - 0.5 * vN.y) - uPlateBox.xy) / (uPlateBox.zw - uPlateBox.xy)).rgb;
  a *= 1.0 - smoothstep(0.38, 0.80, min(g.r, min(g.g, g.b))) * step(-0.36, vN.y);   // под бликом окна снежинки теряются
  if (a < 0.004) discard; o = vec4(vC * a, a);
}`;

const V_GLOW = `${COMMON} layout(location = 0) in vec2 aPos; layout(location = 1) in vec3 iPos; layout(location = 2) in vec4 iData; layout(location = 3) in vec2 iMore;
uniform float uTurn; uniform sampler2D uDepth; out vec2 vQ; out vec3 vC; flat out float vKind;
void main() { // iData: цвет и яркость; iMore: размер и вид (0 — ореол, 1 — звезда с лучами, 2 — искра)
  vec3 v = toView(spin(iPos, uTurn)); vec2 n = v.xy / (v.z * uCam.x); vQ = (aPos - 0.5) * 2.0; float see = 0.0;
  for (int i = 0; i < 5; i++) { vec2 d = i == 0 ? vec2(0.0) : vec2(i < 3 ? float(i * 2 - 3) : 0.0, i > 2 ? float(i * 2 - 7) : 0.0) * 0.008; see += step(v.z - 0.045, farAt(uDepth, n + d)); }
  vC = iData.rgb * iData.a * see * 0.2; vKind = iMore.y; gl_Position = toScreen(n + vQ * iMore.x / (v.z * uCam.x), 1.0);
}`;
const F_GLOW = `#version 300 es
precision highp float; in vec2 vQ; in vec3 vC; flat in float vKind; out vec4 o;
void main() {
  float d = length(vQ), f = max(0.0, 1.0 - d), g = f * f * (0.30 + 0.70 * exp(-d * d * 18.0));
  if (vKind > 0.5) { vec2 a = abs(vQ); float r = max(0.0, 1.0 - a.x * 26.0) * max(0.0, 1.0 - a.y) + max(0.0, 1.0 - a.y * 26.0) * max(0.0, 1.0 - a.x);
    if (vKind < 1.5) { vec2 b = abs(vec2(vQ.x + vQ.y, vQ.x - vQ.y)) * 0.7071; r += 0.45 * (max(0.0, 1.0 - b.x * 30.0) * max(0.0, 1.0 - b.y * 1.7) + max(0.0, 1.0 - b.y * 30.0) * max(0.0, 1.0 - b.x * 1.7)); g = g * 0.75 + r * f * 0.55; } else g = g * 0.6 + r * f; }
  o = vec4(vC * g, 0.0);
}`;

function program(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); gl.attachShader(p, h); }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`globe: ${gl.getProgramInfoLog(p)} ${gl.getAttachedShaders(p).map((h) => gl.getShaderInfoLog(h)).join(' ')}`);
  }
  const u = {};
  for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const { name } = gl.getActiveUniform(p, i); u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}

// восемь узоров снежинок: шесть лучей с веточками, у каждой свой рисунок
function flakeAtlas() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 512, 256); g.strokeStyle = '#fff'; g.lineCap = 'round';
  for (let k = 0; k < 8; k++) {
    const L = 54, branches = 2 + (k % 3), spread = 0.72 + (k % 4) * 0.12;
    g.save(); g.translate((k % 4) * 128 + 64, Math.floor(k / 4) * 128 + 64); g.rotate(k * 0.3);
    for (let a = 0; a < 6; a++) {
      g.rotate(Math.PI / 3); g.lineWidth = 6; g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -L); g.stroke(); g.lineWidth = 4.5;
      for (let b = 1; b <= branches; b++) {
        const y = -L * (b / (branches + 1)) - 4, len = L * (0.44 - b * 0.08) * (1 + (k % 2) * 0.25);
        g.beginPath(); g.moveTo(-Math.sin(spread) * len, y - Math.cos(spread) * len); g.lineTo(0, y); g.lineTo(Math.sin(spread) * len, y - Math.cos(spread) * len); g.stroke();
      }
    }
    g.restore();
  }
  return c;
}

/* ── снег с физикой: оседает как в воде, при встряске — вихрь, ложится на предметы ──────────── */
function makeFlakes(top, turnRate) {
  const P = new Float32Array(FLAKES * 3), V = new Float32Array(FLAKES * 3), D = new Float32Array(FLAKES * 4), M = new Float32Array(FLAKES * 2);
  const spinV = new Float32Array(FLAKES), flip = new Float32Array(FLAKES), phase = new Float32Array(FLAKES), fall = new Float32Array(FLAKES), wait = new Float32Array(FLAKES), alpha = new Float32Array(FLAKES);
  const spawn = (i, anywhere) => {                         // новая снежинка — в верхней половине шара
    const j = i * 3; let x, y, z;
    do { x = rnd(-0.9, 0.9); y = anywhere ? rnd(-0.45, 0.9) : rnd(0.25, 0.92); z = rnd(-0.9, 0.9); } while (x * x + y * y + z * z > 0.84 || y < top(x, z) + 0.03);
    P[j] = x; P[j + 1] = y; P[j + 2] = z; V[j] = V[j + 2] = 0; V[j + 1] = -fall[i]; wait[i] = 0; alpha[i] = anywhere ? 1 : 0;
  };
  for (let i = 0; i < FLAKES; i++) {
    const star = i < STARS, k = i * 4;
    D[k] = rnd(0, 6.28); D[k + 1] = star ? rnd(0.0115, 0.0215) * (Math.random() < 0.15 ? 1.25 : 1) : rnd(0.0038, 0.0078); D[k + 2] = star ? i % 8 : -1;
    M[i * 2 + 1] = star ? rnd(0.8, 1) : rnd(0.7, 1); spinV[i] = rnd(-1.1, 1.1); flip[i] = rnd(0.5, 1.7); phase[i] = rnd(0, 100); fall[i] = star ? rnd(0.045, 0.085) : rnd(0.035, 0.075);
    spawn(i, true);
  }
  let swirl = 0;
  return {
    P, D, M,
    shake(power) {
      swirl = Math.min(1.9, swirl + power);
      for (let i = 0; i < FLAKES; i++) {
        const j = i * 3;
        if (wait[i] > 0) { if (Math.random() > 0.45 + power * 0.55) continue; wait[i] = 0; P[j + 1] += 0.012; }
        const low = clamp(1 - (P[j + 1] + 0.5) / 1.4, 0, 1);
        V[j] += rnd(-0.9, 0.9) * power; V[j + 2] += rnd(-0.9, 0.9) * power; V[j + 1] += rnd(0.4, 1.7) * power * (0.45 + low);
      }
    },
    update(dt, t) {
      swirl *= Math.exp(-dt * 0.5);
      const drag = Math.exp(-dt * 2.3), carry = -turnRate() * 0.9;   // повернули шар — снег внутри отстаёт
      for (let i = 0; i < FLAKES; i++) {
        const j = i * 3, k = i * 4;
        if (wait[i] > 0) {                                           // лежит: на снегу тает из виду, на панаме и ёлке остаётся дольше
          wait[i] -= dt; const ground = P[j + 1] < -0.40;
          if (ground) alpha[i] = Math.max(0, alpha[i] - dt * 0.9); else if (wait[i] < 0.6) alpha[i] = Math.max(0, alpha[i] - dt * 1.8);
          M[i * 2] = alpha[i]; if (wait[i] <= 0) spawn(i, false); continue;
        }
        let x = P[j], y = P[j + 1], z = P[j + 2];
        V[j] += (-z * 1.35 * swirl + Math.sin(t * 0.9 + phase[i]) * 0.04 + z * carry) * dt;
        V[j + 2] += (x * 1.35 * swirl + Math.cos(t * 0.8 + phase[i] * 1.3) * 0.04 - x * carry) * dt;
        V[j + 1] += (-0.25 + swirl * 0.07 * Math.sin(phase[i] + t)) * dt;
        V[j] *= drag; V[j + 1] *= drag; V[j + 2] *= drag;
        if (V[j + 1] < -fall[i]) V[j + 1] += (-fall[i] - V[j + 1]) * 0.25;
        const y0 = y; x += V[j] * dt; y += V[j + 1] * dt; z += V[j + 2] * dt;
        const r = Math.hypot(x, y, z);
        if (r > GLASS_R) {                                           // стекло
          const nx = x / r, ny = y / r, nz = z / r, vn = V[j] * nx + V[j + 1] * ny + V[j + 2] * nz;
          x = nx * GLASS_R; y = ny * GLASS_R; z = nz * GLASS_R;
          if (vn > 0) { V[j] -= 1.4 * vn * nx; V[j + 1] -= 1.4 * vn * ny; V[j + 2] -= 1.4 * vn * nz; }
        }
        const h = top(x, z);                                         // что под снежинкой: снег, панама, рюкзак, крыша фонаря, ёлка…
        if (y < h + 0.004 && y0 > h - 0.05 && V[j + 1] < 0.15) { y = h + 0.004; wait[i] = h < -0.40 ? rnd(1.5, 5) : rnd(5, 16); V[j] = V[j + 1] = V[j + 2] = 0; }
        else if (y < -0.72) { spawn(i, false); continue; }
        P[j] = x; P[j + 1] = y; P[j + 2] = z; D[k] += spinV[i] * dt * (1 + swirl * 1.5); D[k + 3] = Math.cos(t * flip[i] + phase[i]);
        alpha[i] = Math.min(1, alpha[i] + dt * 1.2); M[i * 2] = alpha[i];
      }
    },
  };
}

/**
 * Ставит сцену в container (элемент во всю шапку).
 * src(формат) — адрес файла с данными, формат 'avif' или 'webp'.
 * gx — где по ширине стоит шар (0..1), функция от соотношения сторон.
 * onReady — сцена нарисована, onShake(сила, этоЧеловек) — шар встряхнули (для вибрации и подсказки).
 * onView({ x, y, r }) — где на экране стеклянный шар (центр и радиус в пикселях контейнера):
 *   по нему надпись «2027» уходит за шар по круглому контуру.
 * onFail — 3D нет или данные не загрузились: на экране остаётся готовая картинка.
 * debug: true — время не идёт само, управление через window.__globe (для проверок и картинок-заглушек).
 */
export function mountGlobe({ container, src, gx = (aspect) => (aspect > 1.9 ? 0.72 : 0.7),
  onReady = () => {}, onShake = () => {}, onFail = () => {}, onView = () => {}, debug = false }) {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power', preserveDrawingBuffer: debug });
  if (!gl) { onFail(); return { shake() {}, destroy() {} }; }
  canvas.className = 'globe-canvas';
  container.appendChild(canvas);

  let dead = false, started = false, meta = null, R = null;       // R — всё, что живёт в видеопамяти
  const kept = new Map();                                          // части файла: если телефон отберёт видеопамять, соберём сцену заново
  const shots = [];                                                // кадры поворота: { a — угол, tex }
  let heights = null;

  /* ── сборка ── */
  const makeTex = (img, { mip = false, pre = false } = {}) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, pre); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, pre ? gl.RGBA8 : gl.RGB8, pre ? gl.RGBA : gl.RGB, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (mip) gl.generateMipmap(gl.TEXTURE_2D);
    return t;
  };
  const buffer = (data, usage = gl.STATIC_DRAW, target = gl.ARRAY_BUFFER) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, usage); return b; };
  // набор одинаковых карточек: у каждой своё место (iPos), данные (iData) и ещё пара чисел (iMore)
  const cards = (quad, n, dynamic) => {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const bufs = [3, 4, 2].map((size, i) => { const b = buffer(n * size * 4, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW); gl.enableVertexAttribArray(i + 1); gl.vertexAttribPointer(i + 1, size, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(i + 1, 1); return b; });
    gl.bindVertexArray(null);
    return { vao, n, set(k, a) { gl.bindBuffer(gl.ARRAY_BUFFER, bufs[k]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, a); }, draw() { gl.bindVertexArray(vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n); } };
  };

  let flakes = null, bulbs = null, glints = null;
  const setup = () => {                                            // программы и буферы (и после потери видеопамяти)
    const quad = buffer(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]));
    R = { mesh: program(gl, V_MESH, F_MESH), table: program(gl, V_QUAD, F_TABLE), globe: program(gl, V_QUAD, F_GLOBE), flake: program(gl, V_FLAKE, F_FLAKE), glow: program(gl, V_GLOW, F_GLOW),
      atlas: makeTex(flakeAtlas(), { mip: true }), snow: cards(quad, FLAKES, true), lights: cards(quad, meta.bulbs.length + 2 + GLINTS, true), rect: gl.createVertexArray(), body: gl.createVertexArray(), fbo: gl.createFramebuffer(), depth: [], size: 0, pair: null };
    gl.bindVertexArray(R.rect); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // упрощённая сетка сцены: по ней считается глубина (снежинки перед/за предметами, плавный поворот)
    const m = kept.get('mesh').bytes, nv = meta.mesh[0], ni = meta.mesh[1];
    gl.bindVertexArray(R.body); buffer(m.slice(0, nv * 6)); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.SHORT, true, 0, 0); buffer(m.slice(nv * 6, nv * 6 + ni * 2), gl.STATIC_DRAW, gl.ELEMENT_ARRAY_BUFFER); gl.bindVertexArray(null); R.count = ni;
    for (const s of shots) s.tex = null;
    const h = kept.get('heights').bytes, hm = new Uint16Array(h.buffer, h.byteOffset, h.byteLength / 2), N = meta.heights[0], HR = meta.heights[1], h0 = meta.heights[2], hk = meta.heights[3] / 65535;
    heights = (x, z) => {                                          // высота поверхности под точкой (плавно между клетками)
      const u = (x + HR) / (2 * HR) * N - 0.5, v = (z + HR) / (2 * HR) * N - 0.5;
      if (u < 0 || v < 0 || u >= N - 1 || v >= N - 1) return -0.9;
      const i = u | 0, j = v | 0, a = u - i, b = v - j, k = j * N + i;
      return h0 + hk * ((hm[k] * (1 - a) + hm[k + 1] * a) * (1 - b) + (hm[k + N] * (1 - a) + hm[k + N + 1] * a) * b);
    };
    flakes ||= makeFlakes(heights, () => turnVel);
    if (!glints) {
      glints = [];
      while (glints.length < GLINTS) { const a = rnd(0, 6.283), r = Math.sqrt(Math.random()) * 0.66, x = Math.cos(a) * r, z = Math.sin(a) * r, y = heights(x, z); if (y < -0.44 && y > -0.66) glints.push([x, y + 0.004, z, rnd(0, 6.283), rnd(5, 26), rnd(0.35, 1.1)]); }
      bulbs = meta.bulbs.map(([x, y, z, kind], i) => ({ p: [x, y, z], c: [[1, 0.60, 0.20], [1, 0.16, 0.10], [0.24, 0.46, 1]][kind], k: [1, 0.72, 0.8][kind], f: 0.7 + ((i * 37) % 17) / 17 * 1.5, ph: i * 2.399 }));
    }
  };

  /* ── размер ── */
  let w = 1, h = 1, cx = 0;
  const resize = () => {
    w = Math.max(1, container.clientWidth); h = Math.max(1, container.clientHeight);
    let k = Math.min(devicePixelRatio || 1, 3); k = Math.min(k, Math.sqrt(2.4e6 / (w * h)));   // чётко на любом экране, но не больше 2,4 млн точек
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
    cx = 2 * gx(w / h) - 1;                                        // шар не по центру, а там, где задано (слева — место для надписи)
    if (started && !raf) draw();
  };
  const depthTarget = () => {
    const size = clamp(canvas.height, 256, 1100);
    if (R.size === size) return;
    R.depth.forEach((t) => gl.deleteTexture(t)); R.size = size; R.pair = null;
    R.depth = [0, 1, 2].map(() => {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
      for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
      return t;
    });
  };
  const depthPass = (tex, angle) => {                              // глубина сцены под углом angle
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    if (!started && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('globe: нет карты глубины');
    gl.clear(gl.DEPTH_BUFFER_BIT); gl.uniform1f(use(R.mesh).uTurn, angle); gl.drawElements(gl.TRIANGLES, R.count, gl.UNSIGNED_SHORT, 0);
  };

  /* ── рисование ── */
  let clock = 0, turn = 0, turnVel = 0, wobble = 0, plain = false; // plain — без снега и огней (для проверок)
  const use = (prog) => {
    gl.useProgram(prog.p); const { u } = prog, c = meta.cam, rock = Math.sin(clock * 17) * 0.034 * wobble;
    gl.uniform4f(u.uCam, Math.tan(c.fov / 2), c.half / Math.tan(c.fov / 2), Math.cos(c.el), Math.sin(c.el));
    if (u.uTy) gl.uniform1f(u.uTy, c.ty);
    if (u.uView) gl.uniform3f(u.uView, cx, canvas.height / canvas.width, rock);
    if (u.uFoot) gl.uniform1f(u.uFoot, meta.foot);
    if (u.uTurn) gl.uniform1f(u.uTurn, turn);
    return u;
  };
  const bind = (unit, loc, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(loc, unit); };
  let LP, LD, LM, li;                                              // огни: место, цвет с яркостью, размер с видом
  const put = (p, c, k, size, kind) => {
    const a = li * 3, b = li * 4, d = li * 2; li++;
    LP[a] = p[0]; LP[a + 1] = p[1]; LP[a + 2] = p[2]; LD[b] = c[0]; LD[b + 1] = c[1]; LD[b + 2] = c[2]; LD[b + 3] = k; LM[d] = size; LM[d + 1] = kind;
  };
  const LAMP = [1, 0.58, 0.22], STAR = [1, 0.66, 0.24], ICE = [0.92, 0.96, 1];
  const lights = () => {
    const n = R.lights.n; if (!LP) { LP = new Float32Array(n * 3); LD = new Float32Array(n * 4); LM = new Float32Array(n * 2); }
    li = 0;
    const flick = 1 + Math.sin(clock * 9.1) * Math.sin(clock * 5.3) * 0.07 + Math.sin(clock * 2.1) * 0.04;
    put(meta.lamp, LAMP, 0.52 * flick, 0.40, 0);
    put(meta.star, STAR, 0.62 + 0.16 * Math.sin(clock * 1.9), 0.215 + 0.012 * Math.sin(clock * 1.3), 1);
    for (const b of bulbs) { const on = 0.5 + 0.5 * Math.sin(clock * b.f + b.ph); put(b.p, b.c, b.k * (0.16 + 0.84 * on * on), 0.052 + 0.016 * on, 0); }
    for (const g of glints) { const s = Math.sin(g[3] + turn * g[4] + clock * 0.55); put(g, ICE, s > 0 ? Math.pow(s, 40) * g[5] : 0, 0.017, 2); }
    R.lights.set(0, LP); R.lights.set(1, LD); R.lights.set(2, LM);
  };
  const draw = () => {
    if (!R || gl.isContextLost() || !shots.length) return;
    depthTarget(); gl.disable(gl.BLEND); gl.bindFramebuffer(gl.FRAMEBUFFER, R.fbo); gl.viewport(0, 0, R.size, R.size);
    let i = 0; while (i < shots.length - 2 && shots[i + 1].a <= turn) i++;
    const A = shots[i], B = shots[Math.min(i + 1, shots.length - 1)];
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.clearDepth(1); gl.bindVertexArray(R.body); depthPass(R.depth[0], turn);
    if (R.pair?.[0] !== A.a || R.pair?.[1] !== B.a) { depthPass(R.depth[1], A.a); depthPass(R.depth[2], B.a); R.pair = [A.a, B.a]; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); gl.disable(gl.DEPTH_TEST);
    // стол и фон
    let u = use(R.table); const ax = canvas.width / canvas.height; gl.uniform4f(u.uRect, -2 * ax - 0.1, -1.1, 2 * ax + 0.1, 1.1); gl.uniform1f(u.uRock, 0); gl.uniform1f(u.uTableAspect, meta.tableAspect);
    bind(0, u.uTable, R.tableTex); gl.bindVertexArray(R.rect); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // шар: подставка и стекло + два соседних кадра поворота
    const mix = B.a > A.a ? clamp((turn - A.a) / (B.a - A.a), 0, 1) : 0, pb = meta.plateBox;
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    u = use(R.globe); gl.uniform4f(u.uRect, pb[0] * 2 - 1, 1 - 2 * pb[3], pb[2] * 2 - 1, 1 - 2 * pb[1]); gl.uniform1f(u.uRock, 1); gl.uniform4f(u.uPlateBox, ...pb); gl.uniform4f(u.uCrop, ...meta.crop);
    gl.uniform1f(u.uMix, mix); gl.uniform1f(u.uTa, A.a); gl.uniform1f(u.uTb, B.a);
    bind(0, u.uPlate, R.plateTex); bind(1, u.uA, A.tex); bind(2, u.uB, B.tex); bind(3, u.uFront, R.frontTex); bind(4, u.uDepth, R.depth[0]); bind(5, u.uDepthA, R.depth[1]); bind(6, u.uDepthB, R.depth[2]); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (plain) { gl.bindVertexArray(null); reportView(); return; }
    // огни: сложение света
    lights(); gl.blendFunc(gl.ONE, gl.ONE); u = use(R.glow); bind(4, u.uDepth, R.depth[0]); R.lights.draw();
    // снег
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); u = use(R.flake); gl.uniform3f(u.uLamp, ...meta.lamp); gl.uniform3f(u.uStar, ...meta.star); gl.uniform4f(u.uPlateBox, ...pb);
    bind(0, u.uPlate, R.plateTex); bind(1, u.uAtlas, R.atlas); bind(4, u.uDepth, R.depth[0]); R.snow.set(0, flakes.P); R.snow.set(1, flakes.D); R.snow.set(2, flakes.M); R.snow.draw();
    gl.bindVertexArray(null); reportView();
  };

  // контур стекла на экране (сообщаем, только когда меняется)
  const view = { x: 0, y: 0, r: 0 };
  const reportView = () => {
    const c = meta.cam, T = Math.tan(c.fov / 2), D = c.half / T, dist = D + c.ty * Math.sin(c.el);
    const ny = -c.ty * Math.cos(c.el) / (dist * T), away = Math.hypot(dist, c.ty * Math.cos(c.el));
    const x = (cx + 1) / 2 * w, y = (1 - ny) / 2 * h, r = (h / 2) * Math.tan(Math.asin(Math.min(1, 1.006 / away))) / T;
    if (Math.abs(x - view.x) + Math.abs(y - view.y) + Math.abs(r - view.r) < 0.3) return;
    view.x = x; view.y = y; view.r = r; onView({ ...view });
  };

  /* ── управление: вбок — покрутить (с пределом), нажатие — встряхнуть ── */
  let dragging = false, moved = false, downX = 0, downTurn = 0, lastX = 0, lastMove = 0, idleSince = 0, idlePhase = 0, busy = 0;
  const limits = () => [shots[0]?.a ?? 0, shots[shots.length - 1]?.a ?? 0];   // крутится в пределах уже загруженных кадров
  const shake = (power = 1, byUser = true) => { if (!flakes) return; flakes.shake(power); wobble = Math.min(1.2, wobble + power * 0.8); idleSince = clock; busy = 2; onShake(power, byUser); wake(); };
  canvas.addEventListener('pointerdown', (e) => { dragging = true; moved = false; downX = lastX = e.clientX; downTurn = turn; turnVel = 0; lastMove = performance.now(); });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - downX;
    if (Math.abs(dx) > 7) moved = true;
    if (!moved) return;
    const now = performance.now(), [a, b] = limits();
    turn = clamp(downTurn + dx * 0.0075, a, b); turnVel = turn > a && turn < b ? clamp(((e.clientX - lastX) * 0.0075) / Math.max(0.016, (now - lastMove) / 1000), -4, 4) : 0;
    lastX = e.clientX; lastMove = now; busy = 1;
  });
  const release = () => { if (!dragging) return; dragging = false; idleSince = clock; if (!moved) shake(1); };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', () => { dragging = false; idleSince = clock; });
  canvas.addEventListener('pointerleave', release);

  const step = (dt) => {
    clock += dt; busy = Math.max(0, busy - dt);
    const [a, b] = limits();
    if (!dragging) {
      turn += turnVel * dt; turnVel *= Math.exp(-dt * 3);
      if (clock - idleSince > 3) {                                 // сам слегка поворачивается, начиная с того места, где оставили
        idlePhase += dt * 0.42; const k = 1 - Math.exp(-dt * 0.9 * clamp((clock - idleSince - 3) / 2, 0, 1)); turn += (Math.sin(idlePhase) * IDLE_TURN - turn) * k;
      }
      if (turn < a || turn > b) { turn = clamp(turn, a, b); turnVel = 0; }
    } else if (performance.now() - lastMove > 90) turnVel = 0;
    wobble *= Math.exp(-dt * 3.2);
    flakes.update(Math.min(dt, 0.05), clock);
    draw();
  };

  // рисуем только когда шапка видна; в покое — 30 кадров в секунду, когда трогают — все
  let raf = 0, last = 0, visible = true;
  const loop = (now) => {
    raf = 0;
    if (dead || !visible || document.hidden || !R) return;
    raf = requestAnimationFrame(loop);
    if (!busy && !dragging && now - last < 1000 / 31) return;
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 30; last = now; step(dt);
  };
  const wake = () => { if (debug || !started || raf || dead || !visible || document.hidden) return; last = 0; raf = requestAnimationFrame(loop); };
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(([en]) => { visible = en.isIntersecting; wake(); }) : null;
  io?.observe(container);
  document.addEventListener('visibilitychange', wake);
  const ro = 'ResizeObserver' in window ? new ResizeObserver(resize) : null;

  /* ── загрузка и запуск ── */
  const need = ['mesh', 'heights', 'table', 'plate', 'front', 'f0'];
  const addImage = async (name) => {
    const { bytes, type } = kept.get(name), img = await loadImage(bytes, type);
    if (dead || !R) return;
    if (name === 'table') R.tableTex = makeTex(img); else if (name === 'plate') R.plateTex = makeTex(img, { pre: true }); else if (name === 'front') R.frontTex = makeTex(img);
    else { const a = Number(name.slice(1)) * Math.PI / 180, old = shots.find((s) => s.a === a); if (old) old.tex = makeTex(img, { pre: true }); else { shots.push({ a, tex: makeTex(img, { pre: true }) }); shots.sort((p, q) => p.a - q.a); } }
  };
  const begin = () => {
    resize(); flakes.shake(0.55); step(0.001);                     // не нарисовалось — сюда не дойдём, останется картинка
    started = true; ro?.observe(container);
    if (debug) window.__globe = { step, shake, meta, flakes, view: () => ({ ...view }), turn: (v) => { if (v !== undefined) { turn = v; turnVel = 0; idleSince = clock; } return turn; }, shots: () => shots.length, plain: (v) => { plain = v; }, gl };
    else wake();
    onReady();
  };
  const alive = () => !dead;
  const fail = (e) => { if (dead) return; if (debug) console.error(e); if (!started) { onFail(); api.destroy(); } }; // часть кадров не дошла — шар просто крутится меньше
  (async () => {
    const fmt = (await avifOk()) ? 'avif' : 'webp';
    await readPack(src(fmt), async (name, bytes, m) => {
      meta = m; kept.set(name, { bytes, type: `image/${fmt}` });
      if (!R && kept.has('mesh') && kept.has('heights') && !gl.isContextLost()) setup();
      if (name !== 'mesh' && name !== 'heights') await addImage(name);
      if (!started && R && need.every((n) => kept.has(n))) begin();
    }, alive);
  })().catch(fail);

  // телефон отобрал видеопамять (долго в фоне) — ждём и собираем сцену заново из загруженного
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); cancelAnimationFrame(raf); raf = 0; R = null; });
  canvas.addEventListener('webglcontextrestored', async () => {
    if (dead || !meta) return;
    try { setup(); for (const n of kept.keys()) if (n !== 'mesh' && n !== 'heights') await addImage(n); wake(); } catch { /* останется последняя картинка */ }
  });

  const api = {
    shake,
    destroy() {
      dead = true; cancelAnimationFrame(raf); io?.disconnect(); ro?.disconnect(); document.removeEventListener('visibilitychange', wake);
      try { gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* уже закрыт */ }
      canvas.remove();
    },
  };
  return api;
}
