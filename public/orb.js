
/*
 JARVIS ORB (circuit globe)
 Everything is drawn with code (no photo inside), so it stays sharp at any size.
 Look: golden circuit-board globe, bokeh lights, glowing rim, pupil ring, two thin orbit
 rings and two lens flares.  Motion: the globe turns, rings tilt and change angle, light
 rays flick out, sparks orbit - and all of it reacts to JARVIS speaking.

 HOW TO CONTROL IT (pick one):
   1) JavaScript on the same page:
        jarvis.setSpeaking(true) / jarvis.setSpeaking(false)
        jarvis.setLevel(0.0 - 1.0)    // live loudness, call it many times a second
        jarvis.connectAudio(audioEl)  // an <audio> element or a MediaStream: orb follows the real sound
        jarvis.connectMic()
   2) Inside an <iframe>:  iframe.contentWindow.postMessage({type:'jarvis', speaking:true}, '*')
   3) Let the orb ask your Flask server:  this_file.html?poll=/api/speaking   (returns {"speaking": true, "level": 0.5})

 URL options:  ?transparent=1 (no black background, for overlaying)   ?hint=0 (hide help text)
*/
(() => {
'use strict';

const cv  = document.getElementById('jarvis-orb');
const ctx = cv?.getContext('2d');
const TRANSPARENT=true;
if(!cv || !ctx)return;
const touchGlobe = matchMedia('(hover: none) and (pointer: coarse)').matches;
/* ---------- helpers ---------- */
const TAU = Math.PI * 2;
const clamp  = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const noise = (t, s) => Math.sin(t * 1.3 + s * 7.1) * 0.5 + Math.sin(t * 2.1 + s * 3.7) * 0.3 + Math.sin(t * 3.7 + s * 1.9) * 0.2;

// fixed seed: the globe looks the same every time you open it
let seed = 20261011;
function rnd() {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const gauss = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;

function mul(a, b) {
  const r = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
}
const mrx = a => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; };
const mry = a => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
const mrz = a => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; };
const norm  = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const randUnit = () => norm([gauss(), gauss(), gauss()]);
function basis(n) {
  const h = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm(cross(n, h));
  return { n, u, v: cross(n, u) };
}
const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

/* ---------- canvas + bloom (soft glow) buffers ---------- */
let W = 2, H = 2, DPR = 1, CX = 1, CY = 1, R = 100, Rs = 1, sizeKey = '';
let qLevel = 0, PLIM = 1e9;                       // adaptive quality: drops detail on slow machines
let workMs = 0, slowWork = 0, fastWork = 0, lastDowngrade = 0;   // measured drawing time per frame
const b1 = mk(2, 2), b1x = b1.getContext('2d');   // 1/4 size
const b2 = mk(2, 2), b2x = b2.getContext('2d');   // 1/16 size
const b3 = mk(2, 2), b3x = b3.getContext('2d');   // 1/4 size: both glow layers merged, so the full-size blend happens once
function resize() {
  const iw = cv.clientWidth, ih = cv.clientHeight;
  sizeKey = iw + 'x' + ih;
  W = Math.max(2, iw); H = Math.max(2, ih);               // never let the canvas be 0 px (preview panes start at 0)
  const nativeDpr = window.devicePixelRatio || 1;
  // Keep the circuits sharp on phones even when the particle budget is reduced.
  const phoneDpr = Math.max(1.75, Math.sqrt(1800000 / (W * H)));
  DPR = Math.min(nativeDpr, touchGlobe ? Math.min(phoneDpr, qLevel === 2 ? 1.75 : 2.5) : qLevel >= 1 ? 1 : 1.5);
  cv.width = Math.max(2, Math.round(W * DPR)); cv.height = Math.max(2, Math.round(H * DPR));
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  CX = W / 2; CY = H / 2;
  R  = Math.min(W * 0.27, H * 0.39);                       // globe radius in pixels
  Rs = clamp(R / 260, 0.5, 2.6);                           // scale for line widths / dot sizes
  // Bloom is soft. Sample it at CSS resolution on touch screens while drawing the globe at high DPI.
  const glowWidth = touchGlobe ? W : cv.width, glowHeight = touchGlobe ? H : cv.height;
  b1.width = Math.max(2, Math.round(glowWidth / 4));  b1.height = Math.max(2, Math.round(glowHeight / 4));
  b2.width = Math.max(2, Math.round(glowWidth / 16)); b2.height = Math.max(2, Math.round(glowHeight / 16));
  b3.width = b1.width; b3.height = b1.height;
}
window.addEventListener('resize', resize);
resize();

const F = 5;   // perspective strength: bigger = flatter

/* ---------- speech / energy state ---------- */
const state = {
  demo: false, speaking: false,
  levelExternal: false, extLevel: 0,
  analyser: null, buf: null, lastVoice: -9,
  level: 0,              // 0..1 current loudness
  energy: 0,             // smoothed level (fast attack, slow release)
  mode: 0                // 0 = calm, 1 = speaking (slow blend)
};
function fakeSpeech(t) {  // syllable-like pulses, used when there is no real audio level
  const syll   = 0.5 + 0.5 * Math.sin(t * 11 + Math.sin(t * 3.1) * 2);
  const word   = smooth(-0.6, -0.2, Math.sin(t * 1.9 + 0.7));
  const jitter = 0.75 + 0.25 * Math.sin(t * 23);
  return clamp(syll * word * jitter * 1.15, 0, 1);
}
function updateEnergy(dt, t) {
  if (state.demo) { const ph = t % 13; state.speaking = ph > 4.5 && ph < 11.5; }
  if (state.analyser) {
    const a = state.analyser, buf = state.buf;
    a.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
    state.level = clamp(Math.sqrt(sum / buf.length) * 4.5, 0, 1);
    if (state.level > 0.03) state.lastVoice = t;
    state.speaking = (t - state.lastVoice) < 0.35;
  } else if (state.levelExternal) {
    state.level = clamp(state.extLevel, 0, 1);
  } else {
    state.level = state.speaking ? fakeSpeech(t) : 0;
  }
  const target = state.speaking ? 0.30 + 0.70 * state.level : 0;
  const k = target > state.energy ? 12 : 3;                 // snap up, fade down
  state.energy += (target - state.energy) * Math.min(1, k * dt);
  state.mode   += ((state.speaking ? 1 : 0) - state.mode) * Math.min(1, 2.5 * dt);
}

/* ---------- soft light sprites (bokeh) ---------- */
function makeSprite(disc) {
  const c = mk(64, 64), g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  if (!disc) {
    gr.addColorStop(0,    'rgba(255,222,150,1)');
    gr.addColorStop(0.22, 'rgba(255,178,58,0.85)');
    gr.addColorStop(0.55, 'rgba(248,130,22,0.34)');
    gr.addColorStop(0.85, 'rgba(235,100,14,0.11)');
    gr.addColorStop(1,    'rgba(255,110,10,0)');
  } else {                                  // lens-style disc: brighter edge
    gr.addColorStop(0,    'rgba(255,165,50,0.55)');
    gr.addColorStop(0.62, 'rgba(245,135,28,0.50)');
    gr.addColorStop(0.86, 'rgba(255,185,80,0.85)');
    gr.addColorStop(1,    'rgba(255,150,30,0)');
  }
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return c;
}
const SPR = [makeSprite(false), makeSprite(true)];

/* ---------- circuit-board traces drawn on the globe surface ---------- */
// Lines run along latitude / longitude and turn at right angles, like copper traces.
const TR = (() => {
  const X = [], Y = [], Z = [], eA = [], eB = [], eC = [], nodes = [], nodeC = [];
  const addPt = (lat, lon) => {
    const c = Math.cos(lat);
    X.push(c * Math.cos(lon)); Y.push(Math.sin(lat)); Z.push(c * Math.sin(lon));
    return X.length - 1;
  };
  for (let i = 0; i < 150; i++) {
    const cls = rnd() < 0.25 ? 2 : (rnd() < 0.5 ? 1 : 0);
    let lat = Math.asin(rnd() * 2 - 1) * 0.93, lon = rnd() * TAU;
    let axis = rnd() < 0.5 ? 0 : 1, prev = addPt(lat, lon);
    nodes.push(prev); nodeC.push(cls);
    const nSeg = 3 + ((rnd() * 6) | 0);
    for (let s = 0; s < nSeg; s++) {
      const len = 0.05 + rnd() * 0.30, dir = rnd() < 0.5 ? -1 : 1;
      const steps = Math.max(1, Math.ceil(len / 0.04));
      const lat0 = lat, lon0 = lon;
      for (let k = 1; k <= steps; k++) {
        const d = len * k / steps * dir;
        if (axis === 0) lat = clamp(lat0 + d, -1.35, 1.35);
        else lon = lon0 + d / Math.max(0.3, Math.cos(lat0));
        const p = addPt(lat, lon);
        eA.push(prev); eB.push(p); eC.push(cls); prev = p;
      }
      nodes.push(prev); nodeC.push(cls);
      if (rnd() < 0.85) axis = 1 - axis;
    }
  }
  for (let i = 0; i < 12; i++) {            // long thin guide arcs
    const meridian = rnd() < 0.4;
    const fixed = meridian ? rnd() * TAU : Math.asin(rnd() * 2 - 1) * 0.9;
    let var0 = meridian ? Math.asin(rnd() * 2 - 1) * 0.6 : rnd() * TAU;
    const span = 0.8 + rnd() * 1.9, steps = Math.ceil(span / 0.05);
    let prev = meridian ? addPt(var0, fixed) : addPt(fixed, var0);
    for (let k = 1; k <= steps; k++) {
      const v = var0 + span * k / steps;
      const p = meridian ? addPt(clamp(v, -1.4, 1.4), fixed) : addPt(fixed, v);
      eA.push(prev); eB.push(p); eC.push(0); prev = p;
    }
  }
  const n = X.length;
  return { n, X: Float32Array.from(X), Y: Float32Array.from(Y), Z: Float32Array.from(Z),
           px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
           eA: Int32Array.from(eA), eB: Int32Array.from(eB), eC: Uint8Array.from(eC),
           nodes: Int32Array.from(nodes), nodeC: Uint8Array.from(nodeC) };
})();
const DEPTH_COL = ['rgba(205,85,10,', 'rgba(242,130,24,', 'rgba(255,174,64,'];
const DEPTH_AL  = [0.20, 0.50, 0.95];
const CLS_AL    = [0.70, 1.00, 1.30];
function drawTraces(M, t, E, mode, breath, lw) {
  const { n, X, Y, Z, px, py, pz, eA, eB, eC, nodes, nodeC } = TR;
  for (let i = 0; i < n; i++) {
    const x = X[i] * breath, y = Y[i] * breath, z = Z[i] * breath;
    const sx = M[0] * x + M[1] * y + M[2] * z, sy = M[3] * x + M[4] * y + M[5] * z, sz = M[6] * x + M[7] * y + M[8] * z;
    const s = F / (F - sz);
    px[i] = CX + sx * R * s; py[i] = CY + sy * R * s; pz[i] = sz / breath;
  }
  const bright = 0.80 + 0.32 * E + 0.08 * mode;
  for (let d = 0; d < 3; d++) for (let c = 0; c < 3; c++) {
    ctx.beginPath();
    let any = false;
    for (let e = 0; e < eA.length; e++) {
      if (eC[e] !== c) continue;
      const a = eA[e], b = eB[e], z = (pz[a] + pz[b]) * 0.5;
      if ((z < -0.2 ? 0 : (z < 0.35 ? 1 : 2)) !== d) continue;
      ctx.moveTo(px[a], py[a]); ctx.lineTo(px[b], py[b]); any = true;
    }
    if (!any) continue;
    const flick = 0.88 + 0.12 * Math.sin(t * (1.3 + c * 0.7) + d * 1.9);
    ctx.strokeStyle = DEPTH_COL[d] + clamp(DEPTH_AL[d] * CLS_AL[c] * bright * flick, 0, 1) + ')';
    ctx.lineWidth = lw * (0.85 + 0.35 * c) * (d === 2 ? 1.15 : 1);
    ctx.stroke();
  }
  // glowing joints, a few twinkle
  for (let d = 0; d < 3; d++) {
    ctx.beginPath();
    for (let k = 0; k < nodes.length; k++) {
      const i = nodes[k], z = pz[i];
      if ((z < -0.2 ? 0 : (z < 0.35 ? 1 : 2)) !== d) continue;
      let sz = lw * (1.3 + 0.5 * nodeC[k]);
      if (Math.sin(t * 2.6 + k * 4.3) > 0.9) sz *= 2.4;
      ctx.rect(px[i] - sz / 2, py[i] - sz / 2, sz, sz);
    }
    ctx.fillStyle = DEPTH_COL[d] + clamp((d === 2 ? 0.95 : (d === 1 ? 0.6 : 0.3)) * bright, 0, 1) + ')';
    ctx.fill();
  }
}

/* ---------- bokeh lights floating inside the globe ---------- */
const bokeh = [];
for (let i = 0; i < 480; i++) {
  const r = 0.96 * Math.cbrt(rnd()), v = randUnit();
  bokeh.push({ p: [v[0] * r, v[1] * r, v[2] * r], sz: 2.5 + Math.pow(rnd(), 2.3) * 18, ph: rnd() * TAU,
               fr: 0.6 + rnd() * 2.4, disc: rnd() < 0.35 ? 1 : 0, a: 0.35 + 0.65 * rnd() });
}
function drawBokeh(M, t, E, mode, breath) {
  const bright = 0.75 + 0.35 * E + 0.08 * mode;
  for (const b of bokeh) {
    const x = b.p[0] * breath, y = b.p[1] * breath, z = b.p[2] * breath;
    const X = M[0] * x + M[1] * y + M[2] * z, Y = M[3] * x + M[4] * y + M[5] * z, Z = M[6] * x + M[7] * y + M[8] * z;
    const s = F / (F - Z), front = clamp(0.5 + 0.5 * Z, 0, 1);
    const a = (0.12 + 0.88 * front) * b.a * (0.55 + 0.45 * Math.sin(t * b.fr + b.ph)) * bright;
    if (a < 0.03) continue;
    const sz = b.sz * Rs * (0.7 + 0.5 * s) * (1 + 0.35 * E * Math.sin(t * 7 + b.ph));
    ctx.globalAlpha = Math.min(1, a);
    ctx.drawImage(SPR[b.disc], CX + X * R * s - sz, CY + Y * R * s - sz, sz * 2, sz * 2);
  }
  ctx.globalAlpha = 1;
}

/* ---------- concentric rib rings around the centre (they turn at different speeds) ---------- */
const ribs = [
  { r: 0.19, span: 5.3,  sp:  1.10, dash: [2, 3],  w: 1.0, ratio: 0.90, al: 0.70, a: 0.0, ph: 0.3 },
  { r: 0.25, span: TAU,  sp: -0.60, dash: [1, 4],  w: 1.0, ratio: 0.91, al: 0.55, a: 1.0, ph: 1.1 },
  { r: 0.32, span: 3.4,  sp:  0.80, dash: null,    w: 1.6, ratio: 0.89, al: 0.80, a: 2.0, ph: 2.0 },
  { r: 0.39, span: 2.3,  sp: -1.00, dash: null,    w: 2.4, ratio: 0.90, al: 0.95, a: 0.5, ph: 2.9 },
  { r: 0.47, span: TAU,  sp:  0.35, dash: [1, 5],  w: 0.9, ratio: 0.88, al: 0.50, a: 3.0, ph: 3.7 },
  { r: 0.56, span: 4.0,  sp: -0.45, dash: null,    w: 1.4, ratio: 0.90, al: 0.70, a: 4.0, ph: 4.4 },
  { r: 0.67, span: 2.7,  sp:  0.55, dash: null,    w: 2.5, ratio: 0.89, al: 0.90, a: 5.0, ph: 5.2 },
  { r: 0.79, span: 3.6,  sp: -0.30, dash: null,    w: 1.8, ratio: 0.91, al: 0.65, a: 1.5, ph: 0.8 },
  { r: 0.90, span: 2.1,  sp:  0.40, dash: [6, 4],  w: 1.2, ratio: 0.92, al: 0.55, a: 2.5, ph: 1.9 }
];
function drawRibs(t, tA, E, mode, breath, dt) {
  const bright = 0.80 + 0.45 * E + 0.08 * mode;
  for (const rb of ribs) {
    rb.a += dt * rb.sp * (0.25 + 0.9 * E + 0.5 * mode);
    const rot = 0.25 * Math.sin(tA * 0.31 + rb.ph);
    const ratio = clamp(rb.ratio + 0.07 * Math.sin(tA * 0.43 + rb.ph * 1.7) + 0.05 * E * Math.sin(t * 5 + rb.ph), 0.6, 1);
    const rx = rb.r * R * breath * (1 + 0.04 * E * Math.sin(t * 6 + rb.ph));
    ctx.beginPath();
    ctx.ellipse(CX, CY, rx, rx * ratio, rot, rb.a, rb.a + rb.span);
    ctx.setLineDash(rb.dash ? [rb.dash[0] * Rs, rb.dash[1] * Rs] : []);
    ctx.lineDashOffset = -t * rb.sp * 12 * Rs;
    ctx.lineCap = 'butt';
    ctx.lineWidth = rb.w * 3.4 * Rs; ctx.strokeStyle = 'rgba(235,100,10,' + (0.10 * rb.al * bright) + ')'; ctx.stroke();
    ctx.lineWidth = rb.w * 1.35 * Rs; ctx.strokeStyle = 'rgba(248,150,35,' + clamp(0.95 * rb.al * bright, 0, 1) + ')'; ctx.stroke();
  }
  ctx.setLineDash([]);
}

/* ---------- beaded bands: rows of gold dots along the concentric rings (as in the reference picture) ---------- */
const bands = [
  { r: 0.30, span: 4.6, sp:  0.50, n: 110, spread: 0.030, ratio: 0.88, a: 0.4, ph: 0.2 },
  { r: 0.44, span: 3.2, sp: -0.38, n: 120, spread: 0.040, ratio: 0.90, a: 2.6, ph: 1.4 },
  { r: 0.58, span: 5.4, sp:  0.28, n: 170, spread: 0.045, ratio: 0.89, a: 4.1, ph: 2.5 },
  { r: 0.72, span: 3.8, sp: -0.22, n: 170, spread: 0.050, ratio: 0.91, a: 1.1, ph: 3.6 },
  { r: 0.86, span: 5.8, sp:  0.16, n: 200, spread: 0.055, ratio: 0.90, a: 3.3, ph: 4.7 },
  { r: 0.95, span: 2.4, sp: -0.30, n: 100, spread: 0.035, ratio: 0.92, a: 5.2, ph: 5.5 }
];
for (const bd of bands) {
  bd.dots = [];
  for (let i = 0; i < bd.n; i++) bd.dots.push({ u: rnd(), dr: gauss() * bd.spread, sz: 1.5 + Math.pow(rnd(), 2.2) * 7,
                                                ph: rnd() * TAU, fr: 0.8 + rnd() * 2.2, a: 0.35 + 0.65 * rnd() });
}
function drawBands(t, tA, E, mode, breath, dt) {
  const bright = 0.80 + 0.35 * E + 0.08 * mode;
  const small = [[], [], []];
  for (const bd of bands) {
    bd.a += dt * bd.sp * (0.25 + 0.9 * E + 0.5 * mode);
    const rot = 0.25 * Math.sin(tA * 0.31 + bd.ph);
    const ratio = clamp(bd.ratio + 0.06 * Math.sin(tA * 0.43 + bd.ph * 1.7), 0.6, 1);
    const cr = Math.cos(rot), sr = Math.sin(rot);
    const rx0 = bd.r * R * breath * (1 + 0.03 * E * Math.sin(t * 6 + bd.ph));
    for (const d of bd.dots) {
      const a = bd.a + d.u * bd.span, rr = rx0 * (1 + d.dr);
      const ex = Math.cos(a) * rr, ey = Math.sin(a) * rr * ratio;
      const x = CX + ex * cr - ey * sr, y = CY + ex * sr + ey * cr;
      const env = Math.pow(Math.sin(Math.PI * d.u), 0.5);                      // dots fade out at the ends of a band
      const al = d.a * env * (0.70 + 0.30 * Math.sin(t * d.fr + d.ph)) * bright * 1.15;
      if (al < 0.06) continue;
      const sz = d.sz * Rs * (1 + 0.3 * E * Math.sin(t * 7 + d.ph));
      if (sz > 4 * Rs) { ctx.globalAlpha = Math.min(1, al * 0.9); ctx.drawImage(SPR[0], x - sz, y - sz, sz * 2, sz * 2); }
      else small[al > 0.55 ? 2 : (al > 0.3 ? 1 : 0)].push(x - sz / 2, y - sz / 2, sz);
    }
  }
  ctx.globalAlpha = 1;
  const cols = ['rgba(235,110,18,0.55)', 'rgba(255,150,38,0.8)', 'rgba(255,195,100,0.95)'];
  for (let b = 0; b < 3; b++) {
    ctx.beginPath();
    for (let k = 0; k < small[b].length; k += 3) ctx.rect(small[b][k], small[b][k + 1], small[b][k + 2], small[b][k + 2]);
    ctx.fillStyle = cols[b]; ctx.fill();
  }
}

/* ---------- long light rays from the centre: spokes inside, flick outward when speaking ---------- */
const rays = [];
for (let i = 0; i < 34; i++) {
  const v = norm([rnd() * 2 - 1, (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd()), (rnd() * 2 - 1) * 0.7]);
  const main = i < 9;
  rays.push({ d: v, ext: main ? 0.35 + rnd() * 0.65 : 0.10 + rnd() * 0.50, seed: rnd() * 20,
              w: main ? 1.0 + rnd() * 0.9 : 0.45 + rnd() * 0.45, f: main ? 1 : 0.55 });
}
function drawRays(M, t, E, mode, breath, lw) {
  const mix = 0.2 * mode + 0.8 * E;
  for (const r of rays) {
    const len = (0.985 + r.ext * (0.06 + 0.85 * mix) * (0.7 + 0.3 * noise(t * 0.9, r.seed))) * breath;
    const st = 0.07 * breath;
    const proj = (k) => {
      const x = r.d[0] * k, y = r.d[1] * k, z = r.d[2] * k;
      const X = M[0] * x + M[1] * y + M[2] * z, Y = M[3] * x + M[4] * y + M[5] * z, Z = M[6] * x + M[7] * y + M[8] * z;
      const s = F / (F - Z);
      return [CX + X * R * s, CY + Y * R * s, s];
    };
    const a = proj(st), b = proj(len);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 3) continue;
    const g = ctx.createLinearGradient(a[0], a[1], b[0], b[1]);
    const al = (0.40 + 0.45 * mix) * r.f;
    const edge = clamp(0.985 * breath / len, 0.3, 1);          // where the rim is along the ray
    g.addColorStop(0,    'rgba(250,160,50,' + (al * 0.35) + ')');
    g.addColorStop(0.45 * edge, 'rgba(250,150,40,' + (al * 0.75) + ')');
    g.addColorStop(edge, 'rgba(255,180,70,' + al + ')');
    g.addColorStop(1,    'rgba(255,120,15,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = lw * r.w * (0.8 + 0.7 * E) * clamp(b[2], 0.8, 1.4);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  }
}

/* ---------- orbit rings: two thin ellipses that tilt and change angle, plus one sweeping arc ---------- */
const rings = [
  { r: 1.62, w: 0.0050, span: TAU,         spd: 0.0,  a0: 0.0, ph: 0.0, b: [1.00, 0.0,  0.42], t: [0.10, 0.12, 0.07], f: [0.31, 0.23, 0.17], al: 0.62, ga: 0.0, gs:  0.55, world: true },
  { r: 1.67, w: 0.0050, span: TAU,         spd: 0.0,  a0: 0.0, ph: 2.1, b: [1.05, 0.0, -0.38], t: [0.10, 0.12, 0.07], f: [0.27, 0.19, 0.29], al: 0.62, ga: 3.0, gs: -0.42, world: true },
  { r: 1.20, w: 0.0140, span: 1.25 * Math.PI, spd: 0.70, a0: 1.0, ph: 3.3, b: [0.9, 0.4, 0.2],     t: [0.50, 0.40, 0.30], f: [0.27, 0.17, 0.33], al: 0.85, world: false }
];
function drawRing(rg, Mb, t, tA, E, mode, dt, breath) {
  rg.a0 += dt * rg.spd * (0.25 + 1.6 * E + 0.4 * mode);
  const amp = 0.7 + 0.6 * (0.5 * E + 0.5 * mode);
  const ax = rg.b[0] + rg.t[0] * amp * Math.sin(tA * rg.f[0] * 3 + rg.ph);
  const ay = rg.b[1] + rg.t[1] * amp * Math.sin(tA * rg.f[1] * 3 + rg.ph * 1.3);
  const az = rg.b[2] + rg.t[2] * amp * Math.sin(tA * rg.f[2] * 3 + rg.ph * 0.7);
  const Mr = mul(Mb, mul(mrx(ax), mul(mry(ay), mrz(az))));
  const full = rg.span >= TAU - 0.01;
  const seg = full ? 96 : Math.round(24 + 24 * rg.span / Math.PI);
  const rad = rg.r * breath * (1 + 0.012 * Math.sin(t * 1.7 + rg.ph) + 0.03 * E);
  // reuse the point buffers every frame (fresh arrays each frame caused garbage-collection hitches)
  if (!rg.sx || rg.sx.length !== seg + 1) { rg.sx = new Float32Array(seg + 1); rg.sy = new Float32Array(seg + 1); rg.sz = new Float32Array(seg + 1); }
  const sx = rg.sx, sy = rg.sy, sz = rg.sz;
  for (let j = 0; j <= seg; j++) {
    const a = rg.a0 + rg.span * j / seg, x = Math.cos(a) * rad, y = Math.sin(a) * rad;
    const X = Mr[0] * x + Mr[1] * y, Y = Mr[3] * x + Mr[4] * y, Z = Mr[6] * x + Mr[7] * y;
    const s = F / (F - Z);
    sx[j] = CX + X * R * s; sy[j] = CY + Y * R * s; sz[j] = Z / rad;
  }
  const base = R * rg.w * (0.9 + 0.3 * E);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const CH = 4;
  for (let j0 = 0; j0 < seg; j0 += CH) {
    const j1 = Math.min(seg, j0 + CH);
    let zs = 0; for (let j = j0; j <= j1; j++) zs += sz[j];
    const front = clamp(0.5 + 0.5 * zs / (j1 - j0 + 1), 0, 1);
    const env = full ? 1 : Math.pow(Math.sin(Math.PI * (j0 + j1) / 2 / seg), 0.6);
    const al = rg.al * env * (0.30 + 0.70 * front);
    ctx.beginPath(); ctx.moveTo(sx[j0], sy[j0]);
    for (let j = j0 + 1; j <= j1; j++) ctx.lineTo(sx[j], sy[j]);
    ctx.lineWidth = Math.max(1.5, base * 3.8); ctx.strokeStyle = 'rgba(235,100,10,' + (0.16 * al) + ')'; ctx.stroke();
    ctx.lineWidth = Math.max(0.8, base);       ctx.strokeStyle = 'rgba(250,150,38,' + (0.95 * al) + ')'; ctx.stroke();
    ctx.lineWidth = Math.max(0.5, base * 0.35); ctx.strokeStyle = 'rgba(255,205,120,' + (0.9 * al) + ')'; ctx.stroke();
  }
  if (rg.gs) {                                         // a bright glint travelling along the ring
    rg.ga += dt * rg.gs * (0.5 + 1.4 * E + 0.3 * mode);
    const x = Math.cos(rg.ga) * rad, y = Math.sin(rg.ga) * rad;
    const X = Mr[0] * x + Mr[1] * y, Y = Mr[3] * x + Mr[4] * y, Z = Mr[6] * x + Mr[7] * y;
    const s = F / (F - Z), front = clamp(0.5 + 0.5 * Z / rad, 0, 1);
    const g = (9 + 10 * E) * Rs * (0.6 + 0.6 * front);
    ctx.globalAlpha = clamp(0.35 + 0.65 * front, 0, 1);
    ctx.drawImage(SPR[0], CX + X * R * s - g, CY + Y * R * s - g, g * 2, g * 2);
    ctx.globalAlpha = 1;
  }
}

/* ---------- sparks: orbiting streams + shell dust (the dust makes the rim glitter) ---------- */
const NP = 1600;
const planes = Array.from({ length: 6 }, () => basis(randUnit()));
const ringRadii = [1.0, 1.1, 1.22, 1.38, 1.55];
const parts = [];
for (let i = 0; i < NP; i++) {
  const roll = rnd();
  let bs, r;
  if (roll < 0.16)      { bs = planes[(rnd() * planes.length) | 0]; r = ringRadii[(rnd() * ringRadii.length) | 0] + gauss() * 0.06; }
  else if (roll < 0.52) { bs = basis(randUnit()); r = 0.985 + rnd() * 0.05; }              // dust skin of the globe
  else                  { bs = basis(randUnit()); r = 0.97 * Math.cbrt(rnd()); }           // sparks inside the globe
  parts.push({ u: bs.u, v: bs.v, n: bs.n, r, a: rnd() * TAU,
               w: (0.12 + rnd() * 0.5) * (rnd() < 0.5 ? -1 : 1),
               off: gauss() * 0.04, sz: 0.9 + rnd() * 1.3, tw: rnd() * TAU });
}
const binBuf = [0, 1, 2, 3].map(() => new Float32Array(NP * 3));
const binCnt = [0, 0, 0, 0];
const binCol = ['rgba(205,90,15,0.45)', 'rgba(242,128,25,0.68)', 'rgba(255,168,50,0.86)', 'rgba(255,212,125,1)'];
function drawParticles(M, t, dt, E, mode, breath) {
  binCnt[0] = binCnt[1] = binCnt[2] = binCnt[3] = 0;
  const szScale = clamp(Rs, 0.8, 2.2);
  const speed = 0.35 + 2.2 * E + 0.5 * mode;
  const bright = 0.60 + 0.30 * E + 0.15 * mode;
  const lim = Math.min(NP, PLIM);
  for (let pi = 0; pi < lim; pi++) {
    const p = parts[pi];
    p.a += dt * p.w * speed;
    const ca = Math.cos(p.a), sa = Math.sin(p.a);
    const rr = p.r * breath * (1 + 0.03 * Math.sin(t * 2 + p.tw) + E * (0.15 + 0.65 * Math.abs(Math.sin(p.tw))));
    const x = (ca * p.u[0] + sa * p.v[0]) * rr + p.n[0] * p.off;
    const y = (ca * p.u[1] + sa * p.v[1]) * rr + p.n[1] * p.off;
    const z = (ca * p.u[2] + sa * p.v[2]) * rr + p.n[2] * p.off;
    const X = M[0] * x + M[1] * y + M[2] * z, Y = M[3] * x + M[4] * y + M[5] * z, Z = M[6] * x + M[7] * y + M[8] * z;
    const s = F / (F - Z);
    const front = clamp(0.5 + 0.5 * Z / 1.3, 0, 1);
    const A = (0.18 + 0.82 * front) * (0.55 + 0.45 * Math.sin(t * 3.1 + p.tw)) * bright;
    if (A < 0.08) continue;
    const bin = A > 0.7 ? 3 : (A > 0.45 ? 2 : (A > 0.22 ? 1 : 0));
    const o = binCnt[bin]++ * 3, buf = binBuf[bin], sz = p.sz * szScale * (0.75 + 0.5 * s);
    buf[o] = CX + X * R * s - sz / 2; buf[o + 1] = CY + Y * R * s - sz / 2; buf[o + 2] = sz;
  }
  for (let b = 0; b < 4; b++) {
    ctx.beginPath();
    const buf = binBuf[b];
    for (let k = 0; k < binCnt[b]; k++) ctx.rect(buf[k * 3], buf[k * 3 + 1], buf[k * 3 + 2], buf[k * 3 + 2]);
    ctx.fillStyle = binCol[b];
    ctx.fill();
  }
}

/* ---------- faint glow filling the globe ---------- */
function drawHaze(E, mode, breath) {
  const rr = R * 1.08 * breath;
  const g = ctx.createRadialGradient(CX, CY, 0, CX, CY, rr);
  g.addColorStop(0,    'rgba(250,115,12,' + (0.36 + 0.07 * E + 0.02 * mode) + ')');
  g.addColorStop(0.55, 'rgba(235,80,6,' + (0.21 + 0.03 * E) + ')');
  g.addColorStop(0.88, 'rgba(220,70,5,0.06)');
  g.addColorStop(1,    'rgba(255,80,0,0)');
  ctx.fillStyle = g; ctx.fillRect(CX - rr, CY - rr, rr * 2, rr * 2);
}

/* ---------- pupil: glowing ring in the middle (it lights up and swells when speaking) ---------- */
function drawPupil(t, E, mode, breath, tA) {
  const pr = R * 0.115 * breath * (1 + 0.22 * E + 0.02 * Math.sin(t * 2.2));
  const ratio = 0.92;
  const halo = pr * 6.5;
  let g = ctx.createRadialGradient(CX, CY, 0, CX, CY, halo);
  g.addColorStop(0,   'rgba(250,140,30,' + (0.10 + 0.22 * E) + ')');
  g.addColorStop(0.4, 'rgba(235,95,10,' + (0.05 + 0.06 * E) + ')');
  g.addColorStop(1,   'rgba(255,90,0,0)');
  ctx.fillStyle = g; ctx.fillRect(CX - halo, CY - halo, halo * 2, halo * 2);
  const ring = (rad, w, col, al, dash) => {
    ctx.beginPath(); ctx.ellipse(CX, CY, rad, rad * ratio, 0, 0, TAU);
    ctx.setLineDash(dash ? [dash[0] * Rs, dash[1] * Rs] : []);
    ctx.lineDashOffset = -t * 10 * Rs;
    ctx.lineWidth = w; ctx.strokeStyle = col + clamp(al, 0, 1) + ')'; ctx.stroke();
  };
  ring(pr * 1.00, pr * 0.62, 'rgba(235,100,10,', 0.22 + 0.18 * E);        // glow
  ring(pr * 1.00, pr * 0.24, 'rgba(250,150,35,', 0.95);                   // gold ring
  ring(pr * 1.00, pr * 0.08, 'rgba(255,208,140,', 0.9);                  // hot edge
  ring(pr * 0.62, Math.max(0.8, 1.0 * Rs), 'rgba(250,155,40,', 0.55, [2, 2]);
  ring(pr * 1.55, Math.max(0.8, 1.0 * Rs), 'rgba(250,155,40,', 0.45, [1, 3]);
  ring(pr * 1.95, Math.max(0.8, 0.9 * Rs), 'rgba(245,135,30,', 0.32);
  ctx.setLineDash([]);
  const sa = t * (0.8 + 2.2 * E);                                          // swirl turning inside the ring
  ctx.beginPath();
  for (let k = 0; k <= 70; k++) {
    const u = k / 70, ang = sa + u * 11.5, rad = pr * (0.10 + 0.82 * u);
    const x = CX + Math.cos(ang) * rad, y = CY + Math.sin(ang) * rad * ratio;
    if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.lineWidth = Math.max(1, 1.5 * Rs); ctx.strokeStyle = 'rgba(250,150,38,' + (0.5 + 0.3 * E) + ')'; ctx.stroke();
  for (let i = 0; i < 14; i++) {                                           // bright beads riding the ring
    const a = sa * 0.6 + i * TAU / 14, g2 = (2.6 + 2.2 * Math.abs(Math.sin(t * 1.7 + i * 2.3))) * Rs;
    ctx.globalAlpha = 0.75;
    ctx.drawImage(SPR[0], CX + Math.cos(a) * pr - g2, CY + Math.sin(a) * pr * ratio - g2, g2 * 2, g2 * 2);
  }
  ctx.globalAlpha = 1;
  const cr = pr * (0.55 + 0.35 * E);                                       // centre lights up while speaking
  g = ctx.createRadialGradient(CX, CY, 0, CX, CY, cr);
  g.addColorStop(0,   'rgba(255,225,160,' + (0.06 + 0.60 * E) + ')');
  g.addColorStop(0.5, 'rgba(255,170,55,'  + (0.03 + 0.30 * E) + ')');
  g.addColorStop(1,   'rgba(255,140,30,0)');
  ctx.fillStyle = g; ctx.fillRect(CX - cr, CY - cr, cr * 2, cr * 2);
}

/* ---------- glowing rim of the globe (broken bright segments, comb ticks, loose fragments) ---------- */
const FLARE_ANG = [-0.824, 2.318];            // the two bright points on the rim (upper-right, lower-left)
const frags = Array.from({ length: 46 }, () => ({
  a: rnd() * TAU, len: 0.05 + rnd() * 0.22, dr: (rnd() < 0.5 ? -1 : 1) * (0.012 + rnd() * 0.05),
  w: 0.8 + rnd() * 1.6, sp: (rnd() - 0.5) * 0.12, ph: rnd() * TAU, fr: 0.5 + rnd() * 2
}));
const ticks = Array.from({ length: 96 }, () => ({ a: rnd() * TAU, len: 0.02 + rnd() * 0.06, ph: rnd() * TAU, fr: 0.4 + rnd() * 1.6, al: 0.3 + 0.7 * rnd() }));
function angDiff(a, b) { let d = (a - b) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; }
function drawRim(t, E, mode, breath, dt) {
  const rr = R * 1.02 * breath;
  ctx.lineCap = 'butt';
  const og = ctx.createRadialGradient(CX, CY, rr * 0.90, CX, CY, rr * 1.13);   // soft falloff, no hard band
  og.addColorStop(0,    'rgba(255,110,10,0)');
  og.addColorStop(0.42, 'rgba(245,105,10,' + (0.17 + 0.06 * E) + ')');
  og.addColorStop(1,    'rgba(255,100,5,0)');
  ctx.fillStyle = og; ctx.beginPath(); ctx.arc(CX, CY, rr * 1.13, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.arc(CX, CY, rr, 0, TAU);
  ctx.lineWidth = 8 * Rs; ctx.strokeStyle = 'rgba(245,120,18,' + (0.14 + 0.06 * E) + ')'; ctx.stroke();
  const N = 180, bins = [[], [], [], []];
  for (let i = 0; i < N; i++) {
    const a0 = i / N * TAU;
    const n = 0.5 + 0.5 * (0.5 * Math.sin(3 * a0 + t * 0.4) + 0.3 * Math.sin(5 * a0 - t * 0.3 + 1.7) + 0.2 * Math.sin(9 * a0 + t * 0.6 + 4));
    let al = 0.22 + 0.78 * n * n;
    for (const fa of FLARE_ANG) al += 0.9 * Math.exp(-(angDiff(a0, fa) ** 2) / 0.08);
    al = clamp(al * (0.8 + 0.3 * E), 0, 1.3);
    bins[Math.min(3, (al * 3) | 0)].push(a0, al);
  }
  const wid = [1.6, 2.8, 4.0, 5.4];
  for (let b = 0; b < 4; b++) {
    if (!bins[b].length) continue;
    ctx.beginPath();
    for (let k = 0; k < bins[b].length; k += 2) { const a0 = bins[b][k]; ctx.moveTo(CX + Math.cos(a0) * rr, CY + Math.sin(a0) * rr); ctx.arc(CX, CY, rr, a0, a0 + TAU / N * 1.4); }
    ctx.lineWidth = wid[b] * Rs;
    ctx.strokeStyle = 'rgba(255,' + (118 + b * 20) + ',' + (22 + b * 24) + ',' + (0.45 + 0.18 * b) + ')';
    ctx.stroke();
  }
  ctx.beginPath();                                                   // hot thin line on the brightest parts
  for (let k = 0; k < bins[3].length; k += 2) { const a0 = bins[3][k]; ctx.moveTo(CX + Math.cos(a0) * rr, CY + Math.sin(a0) * rr); ctx.arc(CX, CY, rr, a0, a0 + TAU / N * 1.4); }
  ctx.lineWidth = 1.1 * Rs; ctx.strokeStyle = 'rgba(255,210,130,0.85)'; ctx.stroke();

  // comb of short ticks just inside the rim, drifting slowly around
  ctx.beginPath();
  const drift = t * 0.03;
  for (const tk of ticks) {
    const a = tk.a + drift, f = 0.5 + 0.5 * Math.sin(t * tk.fr + tk.ph);
    if (f * tk.al < 0.25) continue;
    const r1 = rr - tk.len * R * (0.6 + 0.8 * E), r2 = rr - 0.012 * R;
    ctx.moveTo(CX + Math.cos(a) * r1, CY + Math.sin(a) * r1); ctx.lineTo(CX + Math.cos(a) * r2, CY + Math.sin(a) * r2);
  }
  ctx.lineWidth = 1.0 * Rs; ctx.strokeStyle = 'rgba(250,150,40,' + (0.45 + 0.3 * E) + ')'; ctx.stroke();

  // loose bright fragments floating a little off the rim
  for (const f of frags) {
    f.a += dt * f.sp * (1 + 3 * E);
    const fl = 0.45 + 0.55 * Math.sin(t * f.fr + f.ph);
    if (fl < 0.2) continue;
    ctx.beginPath(); ctx.arc(CX, CY, rr + f.dr * R, f.a, f.a + f.len);
    ctx.lineWidth = f.w * Rs; ctx.strokeStyle = 'rgba(255,175,65,' + clamp(0.75 * fl * (0.8 + 0.5 * E), 0, 1) + ')'; ctx.stroke();
  }
}

/* ---------- fine dust cloud drifting off the rim (mostly upper-left, a little lower-right) ---------- */
const dust = [];
for (let i = 0; i < 520; i++) {
  const main = i < 330, mid = main ? -2.35 : 0.55, spread = main ? 0.95 : 0.55;
  dust.push({ a0: mid + gauss() * spread, r0: 1.0 + Math.pow(rnd(), 2.2) * (main ? 0.24 : 0.14),
              sz: 0.7 + rnd() * 1.1, ph: rnd() * TAU, w: 0.3 + rnd() * 0.9, al: 0.35 + 0.65 * rnd() });
}
function drawDust(t, E, breath) {
  const bins = [[], [], []];
  for (const d of dust) {
    const a = d.a0 + 0.10 * Math.sin(t * d.w * 0.5 + d.ph);
    const r = (d.r0 + 0.035 * Math.sin(t * d.w + d.ph * 2) + 0.05 * E * Math.sin(t * 4 + d.ph)) * R * breath;
    const tw = 0.4 + 0.6 * Math.sin(t * d.w * 2.4 + d.ph), al = d.al * tw * (0.75 + 0.6 * E);
    if (al < 0.1) continue;
    const sz = d.sz * Rs;
    bins[al > 0.55 ? 2 : (al > 0.3 ? 1 : 0)].push(CX + Math.cos(a) * r - sz / 2, CY + Math.sin(a) * r - sz / 2, sz);
  }
  const cols = ['rgba(235,110,18,0.45)', 'rgba(255,155,42,0.7)', 'rgba(255,200,110,0.95)'];
  for (let b = 0; b < 3; b++) {
    ctx.beginPath();
    for (let k = 0; k < bins[b].length; k += 3) ctx.rect(bins[b][k], bins[b][k + 1], bins[b][k + 2], bins[b][k + 2]);
    ctx.fillStyle = cols[b]; ctx.fill();
  }
}

/* ---------- the two lens flares on the rim ---------- */
function drawFlares(t, E, mode, breath) {
  const rr = R * 1.0 * breath;
  FLARE_ANG.forEach((fa, i) => {
    const ang = fa + 0.05 * noise(t * 0.3, i + 9);
    const sx = CX + Math.cos(ang) * rr, sy = CY + Math.sin(ang) * rr;
    const tw = 0.72 + 0.28 * Math.sin(t * (2.1 + i * 0.8) + i * 2.2);
    const k = (0.62 + 0.20 * mode + 0.65 * E) * tw;
    const gr = 46 * Rs * (0.8 + 0.6 * k);
    let g = ctx.createRadialGradient(sx, sy, 0, sx, sy, gr);
    g.addColorStop(0,    'rgba(255,225,160,' + clamp(0.95 * k, 0, 1) + ')');
    g.addColorStop(0.25, 'rgba(255,170,55,'  + clamp(0.45 * k, 0, 0.8) + ')');
    g.addColorStop(0.6,  'rgba(245,120,25,'  + clamp(0.14 * k, 0, 0.4) + ')');
    g.addColorStop(1,    'rgba(255,120,20,0)');
    ctx.fillStyle = g; ctx.fillRect(sx - gr, sy - gr, gr * 2, gr * 2);
    const streaks = [[ang, (100 + 210 * k) * Rs, 2.8], [ang + Math.PI / 2, (40 + 80 * k) * Rs, 1.8],
                     [ang + 0.5, (45 + 70 * k) * Rs, 1.2], [ang - 0.5, (45 + 70 * k) * Rs, 1.2]];
    for (const [sa, len, th] of streaks) {
      ctx.save(); ctx.translate(sx, sy); ctx.rotate(sa);
      g = ctx.createLinearGradient(-len, 0, len, 0);
      g.addColorStop(0,   'rgba(255,170,50,0)');
      g.addColorStop(0.5, 'rgba(255,215,140,' + clamp(0.60 * k, 0, 0.95) + ')');
      g.addColorStop(1,   'rgba(255,170,50,0)');
      const h = th * Rs * (0.6 + 0.4 * k);
      ctx.fillStyle = g; ctx.fillRect(-len, -h / 2, len * 2, h);
      ctx.restore();
    }
    ctx.lineCap = 'butt';                                   // faint fan of light spreading outward
    for (let f = -2; f <= 2; f++) {
      const fa2 = ang + f * 0.11, len = (70 + 120 * k) * Rs * (1 - Math.abs(f) * 0.12);
      g = ctx.createLinearGradient(sx, sy, sx + Math.cos(fa2) * len, sy + Math.sin(fa2) * len);
      g.addColorStop(0, 'rgba(255,165,55,' + clamp(0.22 * k, 0, 0.4) + ')'); g.addColorStop(1, 'rgba(255,150,40,0)');
      ctx.strokeStyle = g; ctx.lineWidth = 1.2 * Rs;
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + Math.cos(fa2) * len, sy + Math.sin(fa2) * len); ctx.stroke();
    }
  });
}

/* ---------- bloom: blur the picture a bit and add it back on top ---------- */
// The two glow layers (1/4 and 1/16 size) are mixed at 1/4 size first, so the
// expensive full-size additive blend runs once per frame instead of twice.
// Plain bilinear scaling is used: the glow is a blur anyway, and the browser's
// 'high' quality scaler was the slowest step of the whole frame.
function bloom(E) {
  b1x.setTransform(1, 0, 0, 1, 0, 0); b2x.setTransform(1, 0, 0, 1, 0, 0); b3x.setTransform(1, 0, 0, 1, 0, 0);
  b1x.globalCompositeOperation = 'copy'; b1x.imageSmoothingEnabled = true; b1x.imageSmoothingQuality = 'low';
  b1x.drawImage(cv, 0, 0, b1.width, b1.height);
  b2x.globalCompositeOperation = 'copy'; b2x.imageSmoothingEnabled = true; b2x.imageSmoothingQuality = 'low';
  b2x.drawImage(b1, 0, 0, b2.width, b2.height);
  b3x.imageSmoothingEnabled = true; b3x.imageSmoothingQuality = 'low';
  b3x.globalCompositeOperation = 'copy'; b3x.globalAlpha = 0.27 + 0.10 * E; b3x.drawImage(b1, 0, 0);
  b3x.globalCompositeOperation = 'lighter'; b3x.globalAlpha = 0.34 + 0.14 * E; b3x.drawImage(b2, 0, 0, b3.width, b3.height);
  b3x.globalAlpha = 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'lighter';
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'low';
  ctx.globalAlpha = 1; ctx.drawImage(b3, 0, 0, cv.width, cv.height);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}

/* ---------- main loop ---------- */
let last = performance.now(), t = 0, tA = 0, yaw = 0;
let voiceDots = false;
document.addEventListener('jarvis-voice-visual', event => { voiceDots = event.detail === 'dots'; });
let swipeYaw = 0, swipePitch = 0, targetYaw = 0, targetPitch = 0, pitchUntil = 0;
if (touchGlobe) {
  const voiceOverlay = document.getElementById('voice-overlay');
  const voiceCenter = voiceOverlay?.querySelector('.voice-center');
  cv.style.touchAction = 'none';
  let contact = null;
  for (const surface of [cv, voiceCenter].filter(Boolean)) {
    surface.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch' || !event.isPrimary || voiceDots ||
          (surface === voiceCenter && voiceOverlay.dataset.view !== 'globe')) return;
      contact = {id:event.pointerId, x:event.clientX, y:event.clientY};
      surface.setPointerCapture(event.pointerId);
    });
    surface.addEventListener('pointerup', event => {
      if (contact?.id !== event.pointerId) return;
      const dx = event.clientX - contact.x, dy = event.clientY - contact.y;
      contact = null;
      const absX = Math.abs(dx), absY = Math.abs(dy);
      if (Math.max(absX, absY) < 24) return;
      if (absX >= absY) {
        targetYaw += Math.sign(dx) * clamp(absX * 3 / W, 0.35, 1.25);
        cv.dataset.swipe = dx < 0 ? 'left' : 'right';
      } else if (dy < 0) {
        targetPitch = clamp(absY * 2.6 / W, 0.38, 0.95);
        pitchUntil = t + 1.4;
        cv.dataset.swipe = 'up';
      }
    });
    const clearContact = event => { if (contact?.id === event.pointerId) contact = null; };
    surface.addEventListener('pointercancel', clearContact);
    surface.addEventListener('lostpointercapture', clearContact);
  }
}
function draw(now) {
  const raw = (now - last) / 1000;
  const dt = Math.min(0.05, raw); last = now; t += dt;
  updateEnergy(dt, t);
  if (voiceDots) return;
  const E = state.energy, mode = state.mode;
  tA  += dt * (0.45 + 1.6 * E + 0.5 * mode);
  yaw += dt * (0.16 + 0.55 * mode + 0.5 * E);

  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  if (TRANSPARENT) ctx.clearRect(0, 0, W, H);
  else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
  ctx.globalCompositeOperation = 'lighter';

  if (touchGlobe) {
    const easing = Math.min(1, dt * 12);
    swipeYaw += (targetYaw - swipeYaw) * easing;
    swipePitch += ((t < pitchUntil ? targetPitch : 0) - swipePitch) * easing;
  }
  const pitch = 0.30 + 0.20 * Math.sin(tA * 0.21) + swipePitch, roll = 0.12 * Math.sin(tA * 0.17);
  const M  = mul(mry(yaw + swipeYaw), mul(mrx(pitch), mrz(roll)));
  // the orbit rings only wobble (so they keep their look); the arc ring turns with the globe
  const Mw = mul(mry(0.22 * Math.sin(tA * 0.37) * (1 + 1.4 * E)), mul(mrx(0.09 * Math.sin(tA * 0.29) * (1 + 1.2 * E)), mrz(0.05 * Math.sin(tA * 0.23))));
  const lw = Math.max(0.7, Rs);
  const breath = 1 + 0.03 * Math.sin(t * 1.2) + 0.16 * E;
  cv.dataset.loaded='true';cv.dataset.activity=state.speaking?'speaking':'idle';cv.dataset.expansion=breath.toFixed(4);cv.dataset.audioLevel=state.level.toFixed(3);cv.dataset.scatter=E.toFixed(3);cv.dataset.renderer='circuit';

  drawHaze(E, mode, breath);
  drawBokeh(M, t, E, mode, breath);
  drawTraces(M, t, E, mode, breath, lw);
  drawRibs(t, tA, E, mode, breath, dt);
  drawBands(t, tA, E, mode, breath, dt);
  drawRays(M, t, E, mode, breath, lw * 1.1);
  for (const rg of rings) drawRing(rg, rg.world ? Mw : M, t, tA, E, mode, dt, breath);
  drawParticles(M, t, dt, E, mode, breath);
  drawPupil(t, E, mode, breath, tA);
  drawRim(t, E, mode, breath, dt);
  drawDust(t, E, breath);
  drawFlares(t, E, mode, breath);
  if (!TRANSPARENT) {                                   // gentle orange grade: pulls yellows toward amber
    ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = 'rgb(255,238,218)'; ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
  }
  bloom(E);
}
// Adaptive detail, judged by how long a frame takes to draw (not by the gap
// between frames, which a busy page or a throttled tab also stretches).
// Thin out phone sparks before reducing pixel density. Desktop keeps its own quality steps.
function setQuality(level) {
  const previous = qLevel;
  qLevel = level;
  PLIM = level === 2 ? 600 : touchGlobe && level === 1 ? 1000 : 1e9;
  if (touchGlobe ? (previous === 2) !== (level === 2) : (previous >= 1) !== (level >= 1)) resize();
}
function adaptQuality(ms, now) {
  workMs = workMs ? workMs * 0.94 + ms * 0.06 : ms;
  if (workMs > 11) { slowWork++; fastWork = 0; } else { slowWork = 0; fastWork = workMs < 4.5 ? fastWork + 1 : 0; }
  if (slowWork > 120 && qLevel < 2) {
    setQuality(qLevel + 1); slowWork = 0; lastDowngrade = now;
  } else if (fastWork > 900 && qLevel > 0 && now - lastDowngrade > 30000) {
    setQuality(qLevel - 1);
    fastWork = 0;
  }
  cv.dataset.drawMs = workMs.toFixed(1); cv.dataset.quality = String(qLevel);
}
const MIN_FRAME_MS = 1000 / 75;   // every refresh on a 60 Hz screen; about 60-72 fps on faster screens
let lastFrame = 0;
function frame(now) {
  requestAnimationFrame(frame);                                                // keep the loop alive no matter what
  if (now - lastFrame < MIN_FRAME_MS) return;
  lastFrame = now;
  if (cv.clientWidth + 'x' + cv.clientHeight !== sizeKey) resize();     // pane resized or became visible
  if (document.hidden || cv.clientWidth < 2 || cv.clientHeight < 2) { last = now; return; } // hidden / zero-size: just wait
  try {
    const started = performance.now();
    draw(now);
    if (!voiceDots) adaptQuality(performance.now() - started, now);
    if (!cv.hasAttribute('data-rendered')) cv.setAttribute('data-rendered', '');
  } catch (e) { console.error(e); }
}
requestAnimationFrame(frame);

/* ---------- public controls ---------- */
function setSpeaking(b) { state.demo=false;state.speaking=!!b;if(!b){state.analyser=null;state.levelExternal=false;state.extLevel=0;} }
function setLevel(x)    { state.demo = false; state.levelExternal = true; state.extLevel = +x || 0; state.speaking = state.extLevel > 0.03; }
function prepareAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = window.jarvisAudioContext ||= new AC();
  if(ac.state==='suspended')ac.resume().catch(()=>{});
  return ac;
}
// Unlock audio during the user's gesture, before speech generation finishes.
document.addEventListener('pointerdown',prepareAudio,{once:true});
document.addEventListener('keydown',prepareAudio,{once:true});
async function connectAudio(src) {
  const ac = prepareAudio();
  const isStream = (typeof MediaStream !== 'undefined') && (src instanceof MediaStream);
  const node = isStream ? ac.createMediaStreamSource(src) : ac.createMediaElementSource(src);
  const an = ac.createAnalyser();
  an.fftSize = 512; an.smoothingTimeConstant = 0.6;
  node.connect(an);
  if (!isStream) node.connect(ac.destination);   // keep audio files audible; never route the mic (echo)
  try { await ac.resume(); } catch (e) {}
  state.demo = false; state.levelExternal = false;
  state.buf = new Uint8Array(an.fftSize); state.analyser = an;
}
async function connectMic() {
  const st = await navigator.mediaDevices.getUserMedia({ audio: true });
  return connectAudio(st);
}
window.jarvis = {setSpeaking,setLevel,connectAudio,prepareAudio,state};


new ResizeObserver(resize).observe(cv);
})();
