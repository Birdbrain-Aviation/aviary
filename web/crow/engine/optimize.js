// Iteration mode: improve a design by trying small random changes.
//
// Each step changes one to three variables a little, rebuilds the rocket
// (drag, stability and mass all follow), flies the study's flights, and keeps
// the change if the average score went down. Every candidate meets the same
// winds, motors and gusts (the same draws), so the comparison is fair. The
// step size grows while changes keep working and shrinks when they stop (the
// 1/5 success rule), and jumps back up if it gets stuck. Unsafe flights and
// missed musts count as a fixed penalty; limits (a mass cap, a minimum
// stability) reject a design outright. When you stop, the best and the
// starting design fly again on fresh draws with twice the flights, to show
// whether the gain is real or luck with one set of draws.
import { rng } from "../../shared/js/sim.js";
import { motorToJSON } from "../../shared/js/motors.js";
import { syncDrag } from "./study.js";
import { prepare } from "./flight.js";
import { objective } from "./runs.js";

export const FIN_MATERIALS = { "carbon fiber": 1780, fiberglass: 1850, plywood: 650, basswood: 420, balsa: 170, PLA: 1240, PETG: 1270, ABS: 1050, aluminum: 2700 };
export const CANOPY_CD = { flat: 0.75, cross: 0.8, dome: 0.9, elliptical: 1.5, toroidal: 2.2 };
export const CANOPY_SWING = { flat: 22, cross: 6, dome: 14, elliptical: 9, toroidal: 5 };
const CHUTE_AREAL_MASS = 0.08;   // kg per m² of canopy, lines included

const get = (o, path) => path.reduce((a, k) => (a == null ? undefined : a[k]), o);
function set(o, path, v) { let a = o; for (let i = 0; i < path.length - 1; i++) a = a[path[i]] ??= typeof path[i + 1] === "number" ? [] : {}; a[path[path.length - 1]] = v; }

// What can vary on this rocket, each with a range around its current value.
// motors: the motors to choose from (motor objects that fit the mount).
export function candidates(rocket, motors = []) {
  const out = [];
  const range = (v, lo = 0.75, hi = 1.25, min = 0) => [Math.max(min, v * lo), v * hi];
  const top = rocket.stages.length - 1;
  rocket.stages.forEach((s, k) => {
    const where = rocket.stages.length > 1 ? `${s.name}: ` : "";
    const sh = s.shape;
    if (!sh) return;
    if (k === top && sh.nose) {
      out.push({ id: `s${k}.nose.length`, label: `${where}nose length`, path: ["stages", k, "shape", "nose", "length"], dim: "length", range: range(sh.nose.length) });
      out.push({ id: `s${k}.nose.kind`, label: `${where}nose shape`, path: ["stages", k, "shape", "nose", "kind"], choices: ["ogive", "vonkarman", "parabolic", "elliptical", "conical"] });
    }
    (sh.fins || []).forEach((f, i) => {
      const fn = (sh.fins.length > 1 ? `fin set ${i + 1} ` : "fin ");
      out.push({ id: `s${k}.fins${i}.span`, label: `${where}${fn}span`, path: ["stages", k, "shape", "fins", i, "span"], dim: "length", range: range(f.span) });
      out.push({ id: `s${k}.fins${i}.rootChord`, label: `${where}${fn}root chord`, path: ["stages", k, "shape", "fins", i, "rootChord"], dim: "length", range: range(f.rootChord) });
      out.push({ id: `s${k}.fins${i}.tipChord`, label: `${where}${fn}tip chord`, path: ["stages", k, "shape", "fins", i, "tipChord"], dim: "length", range: [0, Math.max(0.01, 1.5 * (f.tipChord || 0.02))] });
      out.push({ id: `s${k}.fins${i}.sweep`, label: `${where}${fn}sweep`, path: ["stages", k, "shape", "fins", i, "sweep"], dim: "length", range: [0, Math.max(0.01, 1.5 * (f.sweep ?? f.rootChord - (f.tipChord || 0)))] });
      out.push({ id: `s${k}.fins${i}.count`, label: `${where}${fn}count`, path: ["stages", k, "shape", "fins", i, "count"], choices: [3, 4] });
    });
    if (sh.boattail) out.push({ id: `s${k}.boattail.length`, label: `${where}boattail length`, path: ["stages", k, "shape", "boattail", "length"], dim: "length", range: range(sh.boattail.length) });
    out.push({ id: `s${k}.finish`, label: `${where}surface finish`, path: ["stages", k, "shape", "finish"], choices: ["polished", "smooth", "normal"] });
  });
  const ts = rocket.stages[top];
  if (ts.cg > 0) {
    out.push({ id: "ballast.mass", label: "ballast mass", special: "ballastMass", dim: "mass", range: [0, 0.25 * ts.dryMass] });
    out.push({ id: "ballast.position", label: "ballast position (from the top)", special: "ballastPos", dim: "length", range: [0.1 * (ts.length || 1), 0.8 * (ts.length || 1)] });
  }
  (rocket.recovery || []).forEach((d, i) => {
    out.push({ id: `rec${i}.diameter`, label: `${d.name} diameter`, path: ["recovery", i, "diameter"], dim: "length", range: range(d.diameter, 0.6, 1.6) });
    if (d.deploy === "altitude") out.push({ id: `rec${i}.altitude`, label: `${d.name} deploy altitude`, path: ["recovery", i, "altitude"], dim: "length", range: range(d.altitude, 0.6, 2) });
    out.push({ id: `rec${i}.type`, label: `${d.name} canopy type`, special: "canopy", index: i, choices: Object.keys(CANOPY_CD) });
    if (rocket.recovery.length > 1) out.push({ id: `rec${i}.use`, label: `fly the ${d.name.toLowerCase()} at all`, special: "use", index: i, choices: [true, false] });
  });
  if (rocket.airbrakes?.enabled) {
    out.push({ id: "airbrakes.area", label: "airbrake flap area", path: ["airbrakes", "area"], dim: "area", range: range(rocket.airbrakes.area, 0.5, 2) });
    if (rocket.airbrakes.position > 0) out.push({ id: "airbrakes.position", label: "airbrake position", path: ["airbrakes", "position"], dim: "length", range: range(rocket.airbrakes.position, 0.8, 1.2) });
  }
  if (motors.length > 1) out.push({ id: "motor", label: "motor", special: "motor", choices: motors.map((m, i) => i), labels: motors.map((m) => `${m.manufacturer ? m.manufacturer + " " : ""}${m.name} (${Math.round(m.totalImpulse)} Ns)`) });
  for (const c of out) c.current = currentValue(rocket, c, motors);
  return out;
}

function currentValue(rocket, v, motors) {
  if (v.special === "ballastMass") return 0;
  if (v.special === "ballastPos") return rocket.stages[rocket.stages.length - 1].cg;
  if (v.special === "canopy") return rocket.recovery[v.index].type || "flat";
  if (v.special === "use") return true;
  if (v.special === "motor") {
    const m = rocket.stages[0].motor;
    const i = motors.findIndex((x) => x.name === m?.name && Math.abs(x.totalImpulse - (m?.totalImpulse ?? -1)) < 1);
    return i >= 0 ? i : null;
  }
  return get(rocket, v.path);
}

// Fin mass and centroid (m from the stage top) of one fin set.
function finMass(f, stageLen, density) {
  const root = f.rootChord, tip = f.tipChord || 0, span = f.span, sweep = f.sweep ?? Math.max(0, root - tip);
  const area = 0.5 * (root + tip) * span;
  const xc = root + tip > 0 ? (sweep * (root + 2 * tip) + (root * root + root * tip + tip * tip)) / (3 * (root + tip)) : 0;
  return { m: density * (f.thickness || 0.003) * area * (f.count || 3), x: stageLen - (f.fromBase || 0) - root + xc };
}

function shiftMass(stage, dm, x) {
  const m0 = stage.dryMass, m1 = m0 + dm;
  if (m1 <= 0) return;
  if (stage.cg > 0) {
    const cg1 = (m0 * stage.cg + dm * x) / m1;
    if (stage.inertia > 0) stage.inertia = stage.inertia + m0 * (stage.cg - cg1) ** 2 + dm * (x - cg1) ** 2;
    stage.cg = cg1;
  }
  stage.dryMass = m1;
}

export class Optimizer {
  // evaluate(rocket, study) -> Promise<metrics[]> for flights 0..n-1 of the study
  constructor({ rocket, study, vary, motors = [], evaluate, seed = 7 }) {
    this.rocket0 = structuredClone(rocket);
    this.study = structuredClone(study);
    this.evaluate = evaluate;
    this.motors = motors;
    this.vars = vary.map((v) => ({ ...v }));
    this.density = FIN_MATERIALS[study.optimize?.finMaterial] ?? 1850;
    this.limits = study.optimize?.limits || {};
    this.R = rng(seed);
    this.sigma = 0.12; this.stuck = 0; this.iteration = 0; this.flown = 0; this.log = [];
    this.u0 = this.vars.map((v) => this._position(v, v.current));
    this.started = Date.now();
  }

  _position(v, val) {
    if (v.choices) { const i = v.choices.findIndex((c) => c === val); return i < 0 ? 0.5 / v.choices.length : (i + 0.5) / v.choices.length; }
    const [lo, hi] = v.range;
    return hi > lo ? Math.min(1, Math.max(0, (val - lo) / (hi - lo))) : 0.5;
  }
  _value(v, u) {
    if (v.choices) return v.choices[Math.min(v.choices.length - 1, Math.floor(u * v.choices.length))];
    const [lo, hi] = v.range;
    return +(lo + (hi - lo) * u).toPrecision(5);
  }

  build(u) {
    const r = structuredClone(this.rocket0);
    const top = r.stages.length - 1;
    let ballast = 0, ballastAt = r.stages[top].cg;
    const drop = [];
    this.vars.forEach((v, i) => {
      const val = this._value(v, u[i]);
      if (v.special === "ballastMass") ballast = val;
      else if (v.special === "ballastPos") ballastAt = val;
      else if (v.special === "canopy") { const d = r.recovery[v.index]; d.type = val; d.cd = CANOPY_CD[val]; if (d.swing > 0 || d.fill > 0) d.swing = CANOPY_SWING[val]; }
      else if (v.special === "use") { if (!val) drop.push(v.index); }
      else if (v.special === "motor") { if (val != null && this.motors[val]) r.stages[0].motor = motorToJSON(this.motors[val]); }
      else set(r, v.path, val);
    });
    // fins carry their own mass
    r.stages.forEach((s, k) => {
      const before = this.rocket0.stages[k].shape?.fins || [], after = s.shape?.fins || [];
      before.forEach((f0, i) => {
        const f1 = after[i];
        if (!f1 || JSON.stringify(f0) === JSON.stringify(f1)) return;
        const a = finMass(f0, s.length, this.density), b = finMass(f1, s.length, this.density);
        shiftMass(s, -a.m, a.x); shiftMass(s, b.m, b.x);
      });
    });
    // canopies weigh about 80 g per m² (kept at the CG: Crow doesn't know the bay)
    (r.recovery || []).forEach((d, i) => {
      const d0 = this.rocket0.recovery[i];
      const dm = CHUTE_AREAL_MASS * (Math.PI / 4) * ((drop.includes(i) ? 0 : d.diameter ** 2) - d0.diameter ** 2);
      if (Math.abs(dm) > 1e-6) shiftMass(r.stages[top], dm, r.stages[top].cg || 0);
    });
    for (const j of drop.sort((a, b) => b - a)) r.recovery.splice(j, 1);
    if (ballast > 0) shiftMass(r.stages[top], ballast, ballastAt);
    if (this.study.dragFromShape) syncDrag(r, this.study.site);
    return r;
  }

  async _score(u) {
    const r = this.build(u);
    const prep = prepare(r, this.study);
    const why = this._limits(prep);
    if (why) return { score: Infinity, why, rocket: r };
    const metrics = await this.evaluate(r, this.study);
    this.flown += metrics.length;
    return { score: objective(r, this.study, metrics, this.penalty, prep), rocket: r, metrics };
  }

  _limits(prep) {
    if (this.limits.maxLiftoffMass > 0 && prep.liftoffMass > this.limits.maxLiftoffMass + 1e-9) return "over the mass limit";
    const st = prep.stability;
    const margin = st ? Math.min(st.marginLiftoff, st.marginBurnout) : prep.rocket.stability;
    if (this.limits.minStability > 0 && Number.isFinite(margin) && margin < this.limits.minStability - 1e-9) return "under the minimum stability";
    return null;
  }

  async start() {
    this.penalty = 50;
    const first = await this._score(this.u0);
    if (!Number.isFinite(first.score)) throw new Error(`The starting design is ${first.why}.`);
    // penalty: five times the starting average, so the search never trades safety for score
    this.penalty = Math.max(50, 5 * first.score);
    const again = objective(first.rocket, this.study, first.metrics, this.penalty);
    this.base = { u: this.u0.slice(), score: again, rocket: first.rocket };
    this.best = { ...this.base };
    this.log.push({ i: 0, score: again, best: again, accepted: true });
    return this.base;
  }

  async step() {
    this.iteration++;
    const u = this.best.u.slice();
    let k = 1;
    for (let p = Math.exp(-0.7), s = p, x = this.R(); x > s && k < u.length; k++) { p *= 0.7 / k; s += p; }   // 1 + Poisson(0.7)
    const pick = [...u.keys()].sort(() => this.R() - 0.5).slice(0, Math.min(u.length, k));
    for (const i of pick) {
      if (this.vars[i].choices) u[i] = this.R();
      else { let x = u[i] + this.R.gauss() * this.sigma; x = x < 0 ? -x : x > 1 ? 2 - x : x; u[i] = Math.min(1, Math.max(0, x)); }
    }
    const res = await this._score(u);
    const better = res.score < this.best.score - 1e-9;
    if (better) { this.best = { u, score: res.score, rocket: res.rocket }; this.sigma = Math.min(0.35, this.sigma * 1.22); this.stuck = 0; }
    else { this.sigma = Math.max(0.01, this.sigma * 0.95); if (++this.stuck > 60) { this.sigma = 0.15; this.stuck = 0; } }
    const st = { i: this.iteration, score: Number.isFinite(res.score) ? res.score : null, best: this.best.score, accepted: better, why: res.why };
    this.log.push(st);
    return st;
  }

  changes() {
    return this.vars.map((v, i) => {
      const a = this._value(v, this.u0[i]), b = this._value(v, this.best.u[i]);
      const show = (x) => (v.labels ? v.labels[x] ?? "the profile's motor" : x);
      return { id: v.id, label: v.label, dim: v.dim, from: v.special === "motor" && v.current == null ? "the profile's motor" : show(v.current ?? a), to: show(b), changed: v.special === "ballastMass" ? b > 0 : v.choices ? a !== b : Math.abs(b - (v.current ?? a)) > 1e-9 };
    }).filter((c) => c.changed);
  }

  // Fly the best and the starting design on fresh draws, twice the flights.
  async verify() {
    const fresh = { ...this.study, seed: (this.study.seed || 1) + 7919, optimize: { ...this.study.optimize, flights: 2 * (this.study.optimize?.flights || 200) } };
    const run = async (rocket) => objective(rocket, fresh, await this.evaluate(rocket, fresh), this.penalty);
    const start = await run(this.base.rocket), best = await run(this.best.rocket);
    return { flights: fresh.optimize.flights, start, best, improvementPct: start > 0 ? 100 * (1 - best / start) : 0 };
  }
}
