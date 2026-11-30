// Aerodynamics from a rocket's shape: lift, center of pressure, stability and
// drag at every Mach number. Used by the simulator (sim.js) for any rocket
// whose stages all have a shape and a CG, and by Crow for its design work.
//
// A stage's shape (all lengths in metres, measured from the stage's own top):
//   shape: {
//     nose: { length, kind },               // top stage only; kind: ogive, conical,
//                                           //   elliptical, parabolic, vonkarman
//     transitions: [{ at, length, diameter }],  // diameter it changes to
//     boattail: { length, baseDiameter },
//     fins: [{ count, rootChord, tipChord, span, sweep, fromBase,
//              thickness, profile }],       // profile: square, rounded, airfoil, wedge
//     finish: "normal",                     // polished, smooth, normal, unfinished, rough
//     railButtons: 0,
//   }
//   cg: dry CG without the motor, m from the stage's top; inertia: optional
//   pitch moment of inertia about that CG (kg m², as OpenRocket reports it).
//
// Lift: the Barrowman method, as in OpenRocket and RocketPy. A body of
// revolution changing area from A1 to A2 over its length has a lift slope
// 2 (A2 - A1) / A_ref; a fin set N trapezoidal fins of span s on a body of
// radius R has (1 + R / (s + R)) 4 N (s / d)^2 / (1 + sqrt(1 + (2 Lf / (Cr + Ct))^2)),
// growing with Mach as 1 / sqrt(1 - M^2).
//
// Drag, a component build-up after OpenRocket's technical documentation and
// Hoerner: skin friction (Reynolds number, surface finish, compressibility),
// nose and transition pressure drag (tangent-cone method above Mach 1.2),
// boattails, base drag (smaller while the motor burns), fin edges by profile,
// supersonic thickness drag for sharp fins, and rail buttons. Checked against
// a real flight (NDRT 2020, Cd 0.30 from its coast), OpenRocket (Emperor V1) and
// RocketPy's published Calisto curve: see tests/aero.test.js.

const PI = Math.PI;

export const FINISHES = { optimum: 0, polished: 2e-6, smooth: 20e-6, normal: 60e-6, unfinished: 150e-6, rough: 500e-6 };
export const FINISH_LABEL = { optimum: "Ideal (no roughness)", polished: "Polished", smooth: "Smooth paint", normal: "Regular paint", unfinished: "Unfinished", rough: "Rough" };
export const NOSE_KINDS = [["ogive", "Ogive"], ["vonkarman", "Von Kármán"], ["parabolic", "Parabolic"], ["elliptical", "Elliptical"], ["conical", "Conical"]];
export const FIN_PROFILES = [["rounded", "Rounded edges"], ["square", "Square edges"], ["airfoil", "Airfoil"], ["wedge", "Double wedge"]];
const TANGENT_NOSES = new Set(["ogive", "tangent", "vonkarman", "parabolic", "elliptical", "haack"]);
export const PITCH_MACH = [0, 0.3, 0.5, 0.7, 0.8, 0.9];
export const MACH_GRID = [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95, 1.0, 1.05, 1.1, 1.15, 1.2, 1.3, 1.5, 1.75, 2.0, 2.5, 3.0, 3.5, 4.0, 5.0, 6.0, 8.0];
const SUB_END = 0.8, SUP_START = 1.2;

export const hasShape = (r) => !!(r && r.stages && r.stages.length && r.stages.every((s) => s.shape && s.cg > 0)
  && r.stages[r.stages.length - 1].shape.nose);

export function interp(x, xs, ys) {
  if (x <= xs[0]) return ys[0];
  const n = xs.length;
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
  return ys[lo] + ((ys[hi] - ys[lo]) * (x - xs[lo])) / (xs[hi] - xs[lo]);
}

const stageLen = (s) => (s.length > 0 ? s.length : Math.max(0.25, 18 * (s.diameter || 0.05)));

function noseRadius(kind, x, R, L) {
  const f = Math.min(1, Math.max(0, x / L));
  if (kind === "conical") return R * f;
  if (kind === "elliptical") return R * Math.sqrt(Math.max(0, 1 - (1 - f) ** 2));
  if (kind === "parabolic") return R * (2 * f - f * f);
  if (kind === "vonkarman") { const th = Math.acos(1 - 2 * f); return R * Math.sqrt(Math.max(0, th - Math.sin(2 * th) / 2) / PI); }
  const rho = (R * R + L * L) / (2 * R);                       // tangent ogive, the default
  return Math.sqrt(Math.max(0, rho * rho - (L - x) ** 2)) + R - rho;
}

// ---------------------------------------------------------------- geometry
// The part of the rocket still attached when stage `bottom` is the lowest:
// stages bottom..top, laid out from the nose tip down.
export function stackGeometry(rocket, bottom = 0, n = 1200) {
  const st = rocket.stages;
  const order = [];
  for (let k = st.length - 1; k >= bottom; k--) order.push(k);
  let x0 = 0;
  const segs = order.map((k) => { const len = stageLen(st[k]); const seg = { k, x0, len, s: st[k] }; x0 += len; return seg; });
  const L = x0;
  const top = st[st.length - 1];
  const nose = top.shape.nose;
  const Rn = (nose.diameter || top.diameter) / 2;

  // radius along the stack: a list of [x, r] knots, nose sampled finely
  const radiusAt = (x) => {
    if (x < nose.length) return noseRadius(nose.kind || "ogive", x, Rn, nose.length);
    let cur = Rn;
    for (const seg of segs) {
      const sh = seg.s.shape || {};
      const D = seg.s.diameter / 2;
      if (seg !== segs[0] && Math.abs(D - cur) > 1e-9 && !(sh.transitions || []).some((t) => t.at <= 1e-6)) cur = D;
      for (const t of [...(sh.transitions || [])].sort((a, b) => a.at - b.at)) {
        const a = seg.x0 + t.at, b = a + t.length, nr = t.diameter / 2;
        if (x < a) return cur;
        if (x < b) return cur + ((nr - cur) * (x - a)) / Math.max(t.length, 1e-9);
        cur = nr;
      }
      if (sh.boattail && seg.k === bottom) {
        const a = seg.x0 + seg.len - sh.boattail.length, end = sh.boattail.baseDiameter / 2;
        if (x >= a && x <= seg.x0 + seg.len) return cur + ((end - cur) * (x - a)) / Math.max(sh.boattail.length, 1e-9);
      }
      if (x < seg.x0 + seg.len) return cur;
    }
    return cur;
  };
  const xs = new Float64Array(n), rs = new Float64Array(n);
  for (let i = 0; i < n; i++) { const x = (L * i) / (n - 1); xs[i] = x; rs[i] = radiusAt(Math.min(x, L - 1e-9)); }
  let D = 0;
  for (const r of rs) D = Math.max(D, 2 * r);
  for (const seg of segs) D = Math.max(D, seg.s.diameter);

  // fin sets in stack coordinates
  const fins = [];
  for (const seg of segs) for (const f of seg.s.shape?.fins || []) {
    const root = f.rootChord, tip = f.tipChord ?? 0;
    fins.push({ stage: seg.k, count: f.count || 3, root, tip, span: f.span, sweep: f.sweep ?? Math.max(0, root - tip),
      xLe: seg.x0 + seg.len - (f.fromBase || 0) - root, thickness: f.thickness || 0.003, profile: f.profile || "rounded" });
  }
  return { L, D, A: PI * D * D / 4, xs, rs, radiusAt, nose: { length: nose.length, kind: nose.kind || "ogive" }, segs, fins, bottom,
    buttons: (rocket.stages[bottom].shape?.railButtons || 0) * 1.0e-4 };
}

// ---------------------------------------------------------------- lift
function bodyPart(name, g, a, b) {
  const n = 400, dx = (b - a) / n;
  const r0 = g.radiusAt(a), r1 = g.radiusAt(Math.min(b, g.L - 1e-9));
  const A1 = PI * r0 * r0, A2 = PI * r1 * r1;
  if (Math.abs(A2 - A1) < 1e-12) return null;
  let V = 0;
  for (let i = 0; i < n; i++) { const r = g.radiusAt(a + (i + 0.5) * dx); V += PI * r * r * dx; }
  const L = b - a;
  return { name, cna: (2 * (A2 - A1)) / g.A, x: a + L - (V - A1 * L) / (A2 - A1) };
}

export function finSet(name, n, root, tip, span, sweep, xLe, bodyR, refD, mach = 0) {
  const mid = Math.hypot(span, sweep + tip / 2 - root / 2);
  let cna = (4 * n * (span / refD) ** 2) / (1 + Math.sqrt(1 + ((2 * mid) / (root + tip)) ** 2));
  cna *= 1 + bodyR / (span + bodyR);
  cna /= Math.sqrt(Math.max(1 - mach * mach, 0.1));
  const x = xLe + (sweep * (root + 2 * tip)) / (3 * (root + tip)) + (root + tip - (root * tip) / (root + tip)) / 6;
  return { name, cna, x };
}

// Every lifting part. brakes: { position (m from the stack's nose tip), area,
// count } and how far open they are (0-1): deployed flaps act as a small fin set.
export function parts(g, mach = 0, brakes = null, open = 0) {
  const out = [];
  const p = bodyPart("Nose", g, 0, g.nose.length);
  if (p) out.push(p);
  for (const seg of g.segs) {
    const sh = seg.s.shape || {};
    const ts = [...(sh.transitions || [])].sort((a, b) => a.at - b.at);
    ts.forEach((t, i) => { const q = bodyPart(ts.length === 1 ? "Transition" : `Transition ${i + 1}`, g, seg.x0 + t.at, seg.x0 + t.at + t.length); if (q) out.push(q); });
    if (sh.boattail && seg.k === g.bottom) { const q = bodyPart("Boattail", g, g.L - sh.boattail.length, g.L); if (q) out.push(q); }
  }
  g.fins.forEach((f, i) => {
    const r = g.radiusAt(f.xLe + f.root / 2);
    out.push(finSet(g.fins.length === 1 ? "Fins" : `Fins ${i + 1}`, f.count, f.root, f.tip, f.span, f.sweep, f.xLe, r, g.D, mach));
  });
  if (open > 0 && brakes && brakes.position > 0 && brakes.area > 0) {
    const count = brakes.count || 3, each = brakes.area / count;
    const side = Math.sqrt(each / Math.sin(PI / 3));
    const span = side * Math.sin(PI / 3) * open, chord = side * Math.cos((PI / 3) * open);
    if (span > 1e-4) out.push(finSet("Airbrake flaps", count, chord, chord, span, 0, brakes.position, g.radiusAt(brakes.position), g.D, mach));
  }
  return out;
}

export function centerOfPressure(g, mach = 0, brakes = null, open = 0) {
  const ps = parts(g, mach, brakes, open);
  const total = ps.reduce((s, p) => s + p.cna, 0);
  return { cp: total > 0 ? ps.reduce((s, p) => s + p.cna * p.x, 0) / total : NaN, cna: total, parts: ps };
}

// Lift moments over Mach for the pitch dynamics: S0 = sum CNa, S1 = sum CNa x,
// S2 = sum CNa x^2. Above Mach 0.9 the Mach 0.9 values hold (the subsonic fin
// formula doesn't carry through Mach 1).
export function pitchTables(g, brakes = null) {
  const make = (open) => {
    const s0 = [], s1 = [], s2 = [];
    for (const m of PITCH_MACH) {
      const ps = parts(g, m, brakes, open);
      s0.push(ps.reduce((s, p) => s + p.cna, 0));
      s1.push(ps.reduce((s, p) => s + p.cna * p.x, 0));
      s2.push(ps.reduce((s, p) => s + p.cna * p.x * p.x, 0));
    }
    return { s0, s1, s2 };
  };
  const closed = make(0);
  return { mach: PITCH_MACH, closed, open: brakes && brakes.position > 0 ? make(1) : closed };
}

// The body's side profile: area and centroid (for its own lift at large angles).
export function planform(g) {
  let a = 0, m = 0;
  for (let i = 1; i < g.xs.length; i++) { const dx = g.xs[i] - g.xs[i - 1], w = g.rs[i] + g.rs[i - 1]; a += w * dx; m += w * dx * 0.5 * (g.xs[i] + g.xs[i - 1]); }
  return { area: a, x: a > 0 ? m / a : g.L / 2 };
}

// ---------------------------------------------------------------- drag
export function air(altitude, tempOffset = 0) {
  const layers = [[0, 288.15, -0.0065], [11000, 216.65, 0], [20000, 216.65, 0.001], [32000, 228.65, 0.0028], [47000, 270.65, 0], [51000, 270.65, -0.0028], [71000, 214.65, -0.002], [86000, 186.87, 0]];
  const h = Math.max(0, altitude);
  let p = 101325, t = 288.15;
  for (let i = 0; i < layers.length; i++) {
    const [hb, tb, lapse] = layers[i];
    const top = i + 1 < layers.length ? layers[i + 1][0] : 1e9;
    const dh = Math.min(h, top) - hb;
    t = tb + lapse * dh;
    p = lapse ? p * (t / tb) ** (-9.80665 / (287.053 * lapse)) : p * Math.exp((-9.80665 * dh) / (287.053 * tb));
    if (h <= top) break;
  }
  t += tempOffset;
  const rho = p / (287.053 * t), mu = (1.458e-6 * t ** 1.5) / (t + 110.4);
  return { rho, a: Math.sqrt(1.4 * 287.053 * t), nu: mu / rho };
}

const smooth = (a, b, m) => { const s = Math.min(1, Math.max(0, (m - a) / (b - a))); return s * s * (3 - 2 * s); };
export const baseCd = (m) => (m < 1 ? 0.12 + 0.13 * m * m : 0.25 / m);
export const stagnation = (m) => (m < 1 ? 1 + (m * m) / 4 + m ** 4 / 40 : 1.84 - 0.76 / m ** 2 + 0.166 / m ** 4 + 0.035 / m ** 6);
const roundedLe = (m) => (m < 0.9 ? (1 - m * m) ** -0.417 - 1 : m < 1 ? 1 - 1.785 * (m - 0.9) : 1.214 - 0.502 / m ** 2 + 0.1095 / m ** 4);

export function frictionCoefficient(re, mach, rough, length) {
  re = Math.max(re, 1);
  let cf = re < 1e4 ? 1.48e-2 : 1 / (1.5 * Math.log(re) - 5.6) ** 2;
  if (rough > 0 && re > 51 * (rough / length) ** -1.039) cf = 0.032 * (rough / length) ** 0.2;
  if (mach < 1.1) return cf * (1 - 0.1 * mach * mach);
  // OpenRocket divides the roughness-limited value by 1 + 0.18 M^2, which by
  // Mach 5 falls about twice as fast as reference-temperature theory; this uses
  // the milder smooth-wall correction for both (the cautious side).
  return cf / (1 + 0.15 * mach * mach) ** 0.58;
}

function features(g) {
  const out = [];
  const n = g.rs.length;
  const sign = (i) => { const d = g.rs[i + 1] - g.rs[i]; return d > 1e-9 ? 1 : d < -1e-9 ? -1 : 0; };
  let i = 0;
  while (i < n - 1) {
    const s = sign(i);
    if (!s) { i++; continue; }
    let j = i;
    while (j + 1 < n - 1 && sign(j + 1) === s) j++;
    out.push([s > 0 ? "grow" : "shrink", i, j + 1]);
    i = j + 1;
  }
  return out;
}

// Things about the geometry that don't depend on Mach, worked out once.
function dragPrep(g) {
  const feats = features(g);
  let sub = 0;
  for (const [kind, i0, i1] of feats) {
    if (kind !== "grow") continue;
    if (i0 === 0 && TANGENT_NOSES.has(g.nose.kind)) continue;
    const k = Math.max(i1 - 3, i0);
    const phi = Math.atan2(g.rs[i1] - g.rs[k], g.xs[i1] - g.xs[k]);
    sub += 0.8 * Math.sin(phi) ** 2 * PI * (g.rs[i1] ** 2 - g.rs[i0] ** 2);
  }
  // wetted area and roughness, stage by stage (each stage may have its own finish)
  const wet = [];
  for (const seg of g.segs) {
    let w = 0;
    for (let i = 1; i < g.xs.length; i++) {
      const xm = 0.5 * (g.xs[i] + g.xs[i - 1]);
      if (xm < seg.x0 || xm >= seg.x0 + seg.len) continue;
      w += PI * (g.rs[i] + g.rs[i - 1]) * Math.hypot(g.xs[i] - g.xs[i - 1], g.rs[i] - g.rs[i - 1]);
    }
    w *= 1 + 1 / (2 * (g.L / g.D));
    for (const f of g.fins) if (f.stage === seg.k) w += (1 + (2 * f.thickness) / ((f.root + f.tip) / 2)) * 2 * f.count * 0.5 * (f.root + f.tip) * f.span;
    const fin = seg.s.shape?.finish ?? "normal";
    wet.push({ area: w, rough: typeof fin === "number" ? fin : FINISHES[fin] ?? FINISHES.normal });
  }
  const grows = [];
  for (let i = 1; i < g.rs.length; i++) {
    const dr = g.rs[i] - g.rs[i - 1];
    if (dr > 1e-9) grows.push([Math.sin(Math.atan2(dr, g.xs[i] - g.xs[i - 1])), PI * (g.rs[i] ** 2 - g.rs[i - 1] ** 2)]);
  }
  const shrinks = feats.filter((f) => f[0] === "shrink").map(([, i0, i1]) => {
    const ratio = (g.xs[i1] - g.xs[i0]) / Math.max(2 * g.rs[i0] - 2 * g.rs[i1], 1e-9);
    return [Math.min(1, Math.max(0, (3 - ratio) / 2)), PI * (g.rs[i0] ** 2 - g.rs[i1] ** 2)];
  });
  return { sub, wet, grows, shrinks, base: PI * g.rs[g.rs.length - 1] ** 2 };
}

// Each source of drag at one Mach number and altitude (m above sea level), as
// Cd on the reference area. motorD: the burning motor's diameter (the nozzle's
// share of the base), or 0 when it isn't burning.
export function dragComponents(g, mach, altitude = 0, motorD = 0, prep = dragPrep(g)) {
  const m = Math.max(mach, 1e-3);
  const { a, nu } = air(altitude);
  const A = g.A;
  const re = (m * a * g.L) / nu;
  let fr = 0;
  for (const w of prep.wet) fr += frictionCoefficient(re, m, w.rough, g.L) * w.area;
  const out = { friction: fr / A };
  let fore = prep.sub / A;
  if (m > SUB_END) {
    const mm = Math.max(m, SUP_START), beta = Math.sqrt(mm * mm - 1);
    let sup = 0;
    for (const [s, da] of prep.grows) sup += (2.1 * s * s + (0.5 * s) / beta) * da;
    fore += (sup / A - fore) * smooth(SUB_END, SUP_START, m);
  }
  out["nose and transitions"] = fore;
  out.boattail = prep.shrinks.reduce((s, [gam, da]) => s + gam * baseCd(m) * da, 0) / A;
  const base = Math.max(0, prep.base - (motorD > 0 ? (PI * motorD * motorD) / 4 : 0));
  out.base = (baseCd(m) * base) / A;
  let le = 0, te = 0, wave = 0;
  for (const f of g.fins) {
    const edge = f.count * f.span * f.thickness, c2 = Math.cos(Math.atan2(f.sweep, f.span)) ** 2;
    if (f.profile === "square") { le += 0.85 * stagnation(m) * c2 * edge; te += baseCd(m) * edge; }
    else if (f.profile === "rounded") { le += roundedLe(m) * c2 * edge; te += 0.5 * baseCd(m) * edge; }
    else {
      const k = f.profile === "airfoil" ? 16 / 3 : 4, tc = f.thickness / ((f.root + f.tip) / 2);
      const mn = m * Math.cos(Math.atan2(f.sweep, f.span));
      if (mn > 0.85) wave += ((k * tc * tc) / Math.sqrt(Math.max(mn, 1.15) ** 2 - 1)) * smooth(0.85, 1.15, mn) * f.count * 0.5 * (f.root + f.tip) * f.span;
    }
  }
  out["fin edges"] = (le + te) / A;
  out["fin wave"] = wave / A;
  out["rail buttons"] = (0.85 * stagnation(m) * g.buttons) / A;
  return out;
}

export function dragCd(g, mach, altitude = 0, motorD = 0, prep) {
  const c = dragComponents(g, mach, altitude, motorD, prep);
  let s = 0;
  for (const k in c) s += c[k];
  return s;
}

// Power-off and power-on drag curves over MACH_GRID at one altitude.
export function dragCurves(g, altitude = 0, motorD = 0) {
  const prep = dragPrep(g);
  return { mach: MACH_GRID, off: MACH_GRID.map((m) => dragCd(g, m, altitude, 0, prep)), on: MACH_GRID.map((m) => dragCd(g, m, altitude, motorD, prep)) };
}

export function dragBreakdown(g, mach = 0.3, altitude = 0) {
  const c = dragComponents(g, mach, altitude);
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  return { cd: total, parts: Object.entries(c).filter(([, v]) => v > 1e-6).map(([name, cd]) => ({ name, cd, share: cd / total })) };
}

// ---------------------------------------------------------------- the model the simulator uses
// For each stage that can be the lowest one still attached: geometry, lift
// tables, drag curves (at the site's height plus 300 m), the side profile, and
// where each stage sits in the stack. Built once per rocket shape.
export function aeroModel(rocket, site = {}) {
  const stacks = [];
  const ab = rocket.airbrakes;
  for (let b = 0; b < rocket.stages.length; b++) {
    const g = stackGeometry(rocket, b);
    const motor = rocket.stages[b].motorObj || rocket.stages[b].motor;
    const brakes = ab && ab.enabled && ab.position > 0 && b === 0 ? { position: ab.position, area: ab.area, count: ab.count || 3 } : null;
    stacks.push({ g, A: g.A, L: g.L, D: g.D, tables: pitchTables(g, brakes), cd: dragCurves(g, (site.elevation || 0) + 300, motor?.diameter || 0), plan: planform(g), segs: g.segs.map(({ k, x0, len }) => ({ k, x0, len })) });
  }
  return { stacks };
}

// Stability of the whole rocket at liftoff and burnout (calibers), from its shape.
export function stability(rocket, mach = 0) {
  if (!hasShape(rocket)) return null;
  const g = stackGeometry(rocket, 0);
  const cp = centerOfPressure(g, mach);
  const cgAt = (burned) => {
    let m = 0, mx = 0;
    for (const seg of g.segs) {
      const s = seg.s;
      m += s.dryMass; mx += s.dryMass * (seg.x0 + s.cg);
      const mo = s.motorObj || s.motor;
      if (mo) {
        const n = s.motorCount || 1, ml = mo.length > 0 ? mo.length : 0.3 * seg.len;
        const mm = n * (mo.totalMass - (burned && seg.k === 0 ? mo.propMass : 0));
        m += mm; mx += mm * (seg.x0 + seg.len - ml / 2);
      }
    }
    return mx / m;
  };
  const cg0 = cgAt(false), cg1 = cgAt(true);
  return { cp: cp.cp, cna: cp.cna, parts: cp.parts, cgLiftoff: cg0, cgBurnout: cg1, D: g.D, L: g.L,
    marginLiftoff: (cp.cp - cg0) / g.D, marginBurnout: (cp.cp - cg1) / g.D, geometry: g };
}
