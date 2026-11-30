// Shape-based aerodynamics (aero.js) and the simulator's shape physics,
// checked against numbers from outside Aviary: RocketPy (Calisto), OpenRocket
// (Emperor V1) and a real flight log (NDRT 2020).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stackGeometry, centerOfPressure, dragCd, dragCurves, stability, aeroModel, hasShape, interp } from "../web/shared/js/aero.js";
import { FlightSim, prepareRocket, simulate } from "../web/shared/js/sim.js";
import { parseEng, finishMotor } from "../web/shared/js/motors.js";

const here = (f) => new URL(f, import.meta.url);
const csv = (f) => readFileSync(here(f), "utf8").trim().split(/\r?\n/).map((l) => l.split(",").map(Number));
const OFF = csv("data/calisto-power-off.csv"), ON = csv("data/calisto-power-on.csv");
const col = (a, i) => a.map((p) => p[i]);
const [M1670] = parseEng(readFileSync(here("../web/crow/motors/Cesaroni_M1670.eng"), "utf8"));

// RocketPy's Calisto example (its motor masses, not the .eng header's)
export function calisto(extra = {}) {
  return {
    name: "Calisto", recovery: [],
    stages: [{
      name: "Calisto", dryMass: 14.426, diameter: 0.127, length: 2.533, cg: 1.278, inertia: 6.321,
      cd: interp(0.3, col(OFF, 0), col(OFF, 1)), motor: { ...M1670, length: 0.794, totalMass: 4.771, propMass: 2.956 }, motorCount: 1,
      ignition: "pad", separation: "burnout",
      shape: { nose: { length: 0.55829, kind: "vonkarman" }, fins: [{ count: 4, rootChord: 0.12, tipChord: 0.06, span: 0.11, fromBase: 0.085 }],
        boattail: { length: 0.06, baseDiameter: 0.087 }, finish: "normal" },
      ...extra,
    }],
  };
}

// NDRT 2020 (Notre Dame, NASA Student Launch), RocketPy's example data.
const ndrt = () => ({
  stages: [{ dryMass: 18.998, diameter: 0.203, length: 3.391, cg: 1.8, motor: { diameter: 0.075, length: 0.646, totalMass: 4.323, propMass: 2.475, t: [0, 0.1, 3.4, 3.5], f: [0, 1400, 1400, 0] },
    shape: { nose: { length: 0.61, kind: "ogive" }, transitions: [{ at: 1.2, length: 0.127, diameter: 0.155 }],
      fins: [{ count: 4, rootChord: 0.152, tipChord: 0.0762, span: 0.165, sweep: 0.038, fromBase: 0.189, thickness: 0.003175, profile: "rounded" }], finish: "normal" } }],
});

// Emperor V1 as drawn in its OpenRocket file: OpenRocket flies it to 320.6 m on
// an AeroTech F67W in a 2 m/s wind from a vertical rail.
function emperor() {
  const pts = [[0, 0], [0.002, 66.7], [0.016, 74.5], [0.068, 80.6], [0.148, 84.4], [0.257, 86.1], [0.399, 84.2], [0.499, 82.3], [0.601, 78.8], [0.654, 78.1], [0.70, 74.0], [0.75, 66.0], [0.80, 52.0], [0.85, 30.0], [0.89, 12.0], [0.92, 0.0]];
  let I = 0;
  for (let i = 1; i < pts.length; i++) I += 0.5 * (pts[i][1] + pts[i - 1][1]) * (pts[i][0] - pts[i - 1][0]);
  const motor = finishMotor({ name: "F67W", t: pts.map((p) => p[0]), f: pts.map((p) => (p[1] * 62.08) / I), totalMass: 0.0808, propMass: 0.030, diameter: 0.029, length: 0.1 });
  const r = {
    name: "Emperor V1", recovery: [],
    stages: [{ name: "Emperor", dryMass: 0.556, diameter: 0.066, length: 0.645, cg: 0.326, motor, motorCount: 1, ignition: "pad", separation: "burnout",
      shape: { nose: { length: 0.15, kind: "ogive" }, transitions: [{ at: 0.26, length: 0.075, diameter: 0.057 }],
        fins: [{ count: 3, rootChord: 0.1714, tipChord: 0.0396, span: 0.0892, sweep: 0.1093, fromBase: 0.0006, thickness: 0.003, profile: "airfoil" }], finish: "normal" } }],
  };
  const g = stackGeometry(prepareRocket(r), 0);
  r.stages[0].cd = dragCd(g, 0.3, 300);   // keep cd in step with the shape
  return r;
}

function flyToApogee(rocket, site, opts = {}) {
  const sim = new FlightSim(rocket, site, { mode: "ideal", dt: 0.002, ...opts });
  sim.launch();
  let peak = { h: 0, x: 0, y: 0 };
  while (!sim.apogee && sim.t < 120) { sim.step(0.02); if (sim.h > peak.h) peak = { h: sim.h, x: sim.x, y: sim.y }; }
  return { ...peak, sim };
}

test("Barrowman lift and center of pressure match RocketPy's Calisto", () => {
  const g = stackGeometry(prepareRocket(calisto()), 0);
  const cp = centerOfPressure(g, 0);
  // RocketPy: CP 0.4994 m behind the 1.278 m CG, total lift slope 7.21 per radian
  assert.ok(Math.abs(cp.cp - (1.278 + 0.4994)) < 0.003, "CP " + cp.cp);
  assert.ok(Math.abs(cp.cna - 7.21) < 0.02, "CNa " + cp.cna);
  const st = stability(prepareRocket(calisto()));
  assert.ok(Math.abs(st.marginLiftoff - 2.256) < 0.01 && st.marginBurnout > st.marginLiftoff);
});

test("drag build-up: NDRT matches its own flight, Calisto its published curve", () => {
  const g = stackGeometry(prepareRocket(ndrt()), 0);
  // a fit of NDRT 2020's coast (start height, speed and Cd together) gives 0.30 +- 0.03
  for (const m of [0.2, 0.3, 0.45]) assert.ok(Math.abs(dragCd(g, m, 500) - 0.30) < 0.03, `NDRT M${m}: ${dragCd(g, m, 500)}`);
  const c = stackGeometry(prepareRocket(calisto()), 0);
  const ref = { 0.3: 0.382, 1.5: 0.599, 2.0: 0.512 };
  for (const [m, cd] of Object.entries(ref)) assert.ok(Math.abs(dragCd(c, Number(m), 0) / cd - 1) < 0.15, `Calisto M${m}`);
  const cur = dragCurves(c, 0, 0.075);
  assert.ok(cur.on.every((v, i) => v <= cur.off[i] + 1e-12), "a burning motor fills part of the base");
});

test("weathercocking matches RocketPy's 6-DOF Calisto in wind", () => {
  // RocketPy (cant 0): apogee above the pad, m
  const cases = [[0, 5, 3306], [5, 5, 3333], [10, 0, 3236], [15, 0, 3113]];
  for (const [wind, rail, rp] of cases) {
    const rk = calisto();
    const site = { elevation: 1400, tempC: 288.15 - 0.0065 * 1400 - 273.15, windSpeed: wind, windDir: 180, railLength: 5.2, railAngle: rail, railDir: 0 };
    const aero = aeroModel(prepareRocket(rk), site);
    aero.stacks[0].cd = { mach: col(OFF, 0), off: col(OFF, 1), on: col(ON, 1) };   // RocketPy's own curves
    const r = flyToApogee(rk, site, { aero });
    const tol = wind >= 15 ? 0.04 : 0.015;
    assert.ok(Math.abs(r.h / rp - 1) < tol, `wind ${wind}: ${r.h.toFixed(0)} vs ${rp}`);
    if (wind >= 10) assert.ok(r.y < -300, "turns into the wind and peaks upwind: " + r.y);
  }
});

test("Emperor V1 matches OpenRocket in its 2 m/s wind", () => {
  const r = flyToApogee(emperor(), { elevation: 0, tempC: 15, windSpeed: 2, windDir: 270, railLength: 1.0 });
  assert.ok(Math.abs(r.h / 320.6 - 1) < 0.015, "apogee " + r.h);
});

test("profiles without a shape fly as before; with one, the shape decides", () => {
  const plain = calisto(); delete plain.stages[0].shape;
  assert.equal(hasShape(plain), false);
  const a = simulate(plain, { windSpeed: 4, railLength: 5.2 }, { rate: 20 }).summary.apogee;
  const b = simulate(calisto(), { windSpeed: 4, railLength: 5.2 }, { rate: 20 }).summary.apogee;
  assert.ok(a > 0 && b > 0 && Math.abs(a - b) > 1, "the shape changes the flight");
  // scaling cd scales the whole curve
  const draggy = calisto({ cd: 2 * calisto().stages[0].cd });
  assert.ok(simulate(draggy, { railLength: 5.2 }, { rate: 20 }).summary.apogee < 0.8 * b);
});

test("an unstable rocket tumbles", () => {
  const r = flyToApogee(calisto({ cg: 2.2 }), { windSpeed: 3, railLength: 5.2 });
  assert.ok(r.sim.maxAoa * 57.3 > 60, "max angle of attack " + r.sim.maxAoa * 57.3);
  assert.ok(r.h < 0.6 * flyToApogee(calisto(), { windSpeed: 3, railLength: 5.2 }).h);
});

test("two stages: the upper stage flies on its own shape after separation", () => {
  const upper = calisto().stages[0];
  const booster = { name: "Booster", dryMass: 6, diameter: 0.127, length: 1.0, cg: 0.5, cd: 0.4, motor: upper.motor, motorCount: 1, ignition: "pad", separation: "burnout",
    shape: { fins: [{ count: 4, rootChord: 0.2, tipChord: 0.1, span: 0.14, fromBase: 0 }] } };
  const two = { name: "Two", recovery: [], stages: [booster, { ...upper, name: "Sustainer", ignition: "direct", ignitionDelay: 0, shape: { ...upper.shape, fins: [{ count: 4, rootChord: 0.12, tipChord: 0.06, span: 0.08, fromBase: 0 }] } }] };
  assert.ok(hasShape(two));
  const am = aeroModel(prepareRocket(two), {});
  assert.equal(am.stacks.length, 2);
  assert.ok(am.stacks[0].L > am.stacks[1].L + 0.99);
  const out = simulate(two, { railLength: 5.2 }, { rate: 20 });
  assert.ok(out.events.some((e) => e.type === "separation") && out.summary.apogee > 4000, "apogee " + out.summary.apogee);
});

test("opt-in air and canopy extras: shear, turbulence, fill, swing, opening load", () => {
  const rk = calisto();
  rk.recovery = [{ id: "main", name: "Main", kind: "main", diameter: 2.5, cd: 0.8, deploy: "apogee", delay: 1, fill: 8, swing: 14, suspension: 4 }];
  const base = { railLength: 5.2, windSpeed: 5 };
  const calm = simulate(rk, base, { rate: 10 }).summary;
  const sheared = simulate(rk, { ...base, windShear: 1 / 7, windHeight: 2 }, { rate: 10 }).summary;
  assert.ok(sheared.drift > 1.3 * calm.drift, `wind grows with height: ${sheared.drift} vs ${calm.drift}`);
  assert.ok(calm.openingLoad > 1.5 * 9.80665 && calm.openingLoad < 60 * 9.80665, "opening load " + calm.openingLoad);
  const t1 = new FlightSim(rk, { ...base, turbulence: "moderate" }, { seed: 3 });
  const t2 = new FlightSim(rk, { ...base, turbulence: "moderate" }, { seed: 3 });
  for (const s of [t1, t2]) { s.launch(); for (let i = 0; i < 400; i++) s.step(0.05); }
  assert.equal(t1.h, t2.h, "turbulence is repeatable for a seed");
  assert.notEqual(t1.updraft, 0);
});
