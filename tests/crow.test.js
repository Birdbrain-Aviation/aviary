// Crow's engine: goals, flight-day variation, the flight-computer model,
// runs, safety checks, iteration mode and the importer for old Crow configs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parseGoalText, scoreFlight, checkGoal, describeGoal } from "../web/crow/engine/goals.js";
import { parseQuantity } from "../web/crow/engine/quantity.js";
import { defaultStudy, sampleParams, nominalParams, syncDrag, importCrowConfig } from "../web/crow/engine/study.js";
import { prepare, flyOne, flightComputer, predictApogee } from "../web/crow/engine/flight.js";
import { flyRange, summarize } from "../web/crow/engine/runs.js";
import { Optimizer, candidates, CANOPY_CD } from "../web/crow/engine/optimize.js";
import { parseEng, finishMotor } from "../web/shared/js/motors.js";

const FT = 0.3048;
const here = (f) => new URL(f, import.meta.url);
const eng = (name) => parseEng(readFileSync(here(`../web/crow/motors/${name}.eng`), "utf8"))[0];

// A small single-stage rocket with a shape (Emperor-sized), F67W-like motor.
function rocket({ brakes = false } = {}) {
  const pts = [[0, 0], [0.02, 75], [0.25, 86], [0.6, 79], [0.8, 52], [0.92, 0]];
  const r = {
    id: "t", name: "Test", descentBodyCd: 0.8, stability: 1.5,
    stages: [{ name: "Test", dryMass: 0.556, diameter: 0.066, length: 0.645, cg: 0.326, cd: 0.4, ignition: "pad", separation: "burnout", motorCount: 1,
      motor: finishMotor({ name: "F67W", t: pts.map((p) => p[0]), f: pts.map((p) => p[1] * 62 / 61.5), totalMass: 0.0808, propMass: 0.030, diameter: 0.029, length: 0.1 }),
      shape: { nose: { length: 0.15, kind: "ogive" }, transitions: [{ at: 0.26, length: 0.075, diameter: 0.057 }],
        fins: [{ count: 3, rootChord: 0.1714, tipChord: 0.0396, span: 0.0892, sweep: 0.1093, fromBase: 0.0006, thickness: 0.003, profile: "airfoil" }], finish: "normal" } }],
    recovery: [{ id: "m", name: "Main", kind: "chute", diameter: 0.5, cd: 0.8, deploy: "apogee", delay: 0.5, fill: 8, swing: 12 }],
  };
  if (brakes) r.airbrakes = { enabled: true, name: "brake", area: 0.002, cd: 1.2, travel: 0.3, position: 0.4, count: 3 };
  return r;
}
function study(r, extra = {}) {
  const s = defaultStudy(r, { elevation: 150, railLength: 1.8, windSpeed: 2 });
  s.flights = 40; s.optimize.flights = 24;
  syncDrag(r, s.site);
  return Object.assign(s, extra);
}

test("goals in plain words, and scoring", () => {
  const r = parseGoalText("800 ft apogee, 37 to 40 seconds, land under 20 ft/s, ARC scoring, blah");
  assert.deepEqual(r.read, ["Apogee of 800 ft [1 pt per ft]", "Flight time between 37 and 40 s [4 pt per s]", "Landing speed at most 20 ft/s"]);
  assert.deepEqual(r.skipped, ["blah"]);
  const s = scoreFlight(r.goals, { apogee: 790 * FT, flightTime: 41, landingSpeed: 19 * FT });
  assert.ok(Math.abs(s.total - (10 + 4 + 0)) < 1e-6, "score " + s.total);
  const must = parseGoalText("must leave the rail faster than 52 ft/s").goals[0];
  assert.equal(must.hard, true);
  assert.equal(scoreFlight([must], { railExitSpeed: 40 * FT }).failed, true);
  assert.ok(Math.abs(parseQuantity("650 g", "mass").si - 0.65) < 1e-12 && parseQuantity("20 G", "acceleration").unit === "G");
  assert.deepEqual(checkGoal({ metric: "apogee", type: "window", low: 9, high: 3, unit: "ft" }).length, 1);
  assert.match(describeGoal({ metric: "drift", type: "limit", high: 2900, unit: "ft", pointsPerUnit: 0.02 }), /at most 2900 ft/);
});

test("flight-day variation is repeatable and stays in its bounds", () => {
  const s = study(rocket());
  const a = sampleParams(s, 3), b = sampleParams(s, 3), c = sampleParams(s, 4);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  for (let i = 0; i < 200; i++) {
    const p = sampleParams(s, i);
    assert.ok(Math.abs(p.motorImpulse - 1) <= 0.03 + 1e-12 && p.windSpeed >= 0 && p.windSpeed <= 6 && Math.abs(p.windDir - 270) <= 30);
  }
  assert.equal(nominalParams(s).motorImpulse, 1);
});

test("the flight computer's accuracy decides how well airbrakes hit a target", () => {
  const r = rocket({ brakes: true });
  const target = 280;
  const miss = (acc) => {
    const s = study(r, { flightComputer: { accuracy: acc } });
    s.airbrakes.target = target;
    const prep = prepare(r, s);
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += Math.abs(flyOne(prep, s, sampleParams(s, i)).metrics.apogee - target);
    return sum / 16;
  };
  const good = miss(10), bad = miss(2);
  assert.ok(good < 4, "accuracy 10 misses by " + good);
  assert.ok(bad > 1.5 * good, `accuracy 2 (${bad}) should miss by more than 10 (${good})`);
  assert.ok(flightComputer(10).altitudeNoise < flightComputer(1).altitudeNoise);
  assert.ok(predictApogee(100, 50, 1, 1.2, 0.002) < 100 + 50 * 50 / (2 * 9.80665));
});

test("a run: deployments by the flight computer, safety checks, summary", () => {
  const r = rocket();
  const s = study(r);
  s.goals = parseGoalText("800 ft apogee, land under 25 ft/s").goals;
  const { params, metrics } = flyRange(r, s, 0, s.flights);
  const sum = summarize(r, s, params, metrics);
  assert.equal(sum.flights, 40);
  assert.ok(sum.passRate === 1, "safe rocket: " + sum.passRate);
  assert.equal(sum.metrics.apogee.unit, "ft");                 // shown in the goal's unit
  assert.ok(sum.metrics.apogee.median > 820 && sum.metrics.apogee.median < 1250, "apogee " + sum.metrics.apogee.median);
  assert.ok(metrics.every((m) => m.deployAfterApogee > 0 && m.deployAfterApogee < 3), "the flight computer deploys just after apogee");
  assert.ok(sum.safety.find((c) => c.name === "Stability margin").status === "pass");
  assert.ok(sum.sensitivity.length > 0 && Math.abs(sum.sensitivity.reduce((a, x) => a + x.share, 0) - 1) < 1e-9);
  // a short rail is caught
  const short = study(r); short.site.railLength = 0.3;
  const m2 = flyRange(r, short, 0, 10);
  assert.ok(summarize(r, short, m2.params, m2.metrics).passRate < 1);
});

test("iteration mode finds the ballast that hits a target and never gets worse", async () => {
  const r = rocket();
  const s = study(r);
  s.goals = [{ metric: "apogee", type: "target", value: 600, unit: "ft", pointsPerUnit: 1 }];
  const vary = candidates(r).filter((c) => c.id.startsWith("ballast"));
  vary[0].range = [0, 0.4];
  const evaluate = async (rk, st) => flyRange(rk, st, 0, st.optimize.flights).metrics;
  const opt = new Optimizer({ rocket: r, study: s, vary, evaluate });
  const base = await opt.start();
  for (let i = 0; i < 40; i++) await opt.step();
  assert.ok(opt.best.score < 0.3 * base.score, `${opt.best.score} vs ${base.score}`);
  const bests = opt.log.map((x) => x.best);
  assert.ok(bests.every((b, i) => i === 0 || b <= bests[i - 1] + 1e-12));
  assert.ok(opt.best.rocket.stages[0].dryMass > r.stages[0].dryMass, "added ballast");
  const check = await opt.verify();
  assert.ok(check.best < check.start);
  assert.ok(opt.changes().some((c) => c.id === "ballast.mass"));
});

test("iteration mode: limits, fin mass, canopy type, dropping a parachute, motors", async () => {
  const r = rocket();
  r.recovery.unshift({ id: "d", name: "Drogue", kind: "drogue", diameter: 0.2, cd: 0.8, deploy: "apogee", delay: 0 });
  r.recovery[1].deploy = "altitude"; r.recovery[1].altitude = 100;
  const s = study(r);
  const motors = [eng("AeroTech_K480W"), eng("Cesaroni_2772L640-P")];
  const all = candidates(r, motors);
  const ids = all.map((c) => c.id);
  for (const id of ["s0.nose.length", "s0.fins0.span", "ballast.mass", "rec0.use", "rec1.type", "rec1.altitude", "motor"]) assert.ok(ids.includes(id), id);
  const evaluate = async (rk, st) => flyRange(rk, st, 0, 4).metrics;
  const pick = (id) => all.find((c) => c.id === id);
  const opt = new Optimizer({ rocket: r, study: s, vary: [pick("s0.fins0.span"), pick("rec1.type"), pick("rec0.use"), pick("motor")], evaluate, motors });
  const u = opt.u0.slice();
  u[0] = 1; u[1] = 0.99; u[2] = 0.9;
  const built = opt.build(u);
  assert.ok(built.stages[0].dryMass > r.stages[0].dryMass, "bigger fins weigh more");
  assert.equal(built.recovery.length, 1);
  assert.equal(built.recovery[0].type, "toroidal");
  assert.equal(built.recovery[0].cd, CANOPY_CD.toroidal);
  assert.notEqual(built.stages[0].cd, r.stages[0].cd, "drag follows the shape");
  u[3] = 0.99;
  assert.equal(opt.build(u).stages[0].motor.name, motors[1].name);
  s.optimize.limits = { maxLiftoffMass: 0.1 };
  const capped = new Optimizer({ rocket: r, study: s, vary: [pick("s0.fins0.span")], evaluate });
  await assert.rejects(capped.start(), /over the mass limit/);
});

test("old Crow configs import as a profile and a study", () => {
  const cfg = {
    crow: 1, name: "Emperor V1",
    rocket: { mass: "556 g", diameter: "66 mm", length: "0.645 m", cg: "326 mm",
      shape: { nose: { length: "0.15 m", kind: "ogive" }, transitions: [{ from_nose: "0.26 m", length: "0.075 m", diameter: "57 mm" }],
        fins: { count: 3, root_chord: "0.1714 m", tip_chord: "0.0396 m", span: "0.0892 m", sweep: "0.1093 m", from_base: "0.0006 m", thickness: "3 mm", profile: "airfoil" }, finish: "normal" } },
    motor: { name: "F67W", total_mass: "80.8 g", propellant_mass: "30 g", diameter: "29 mm", thrust_curve: [[0, 0], [0.02, 75], [0.6, 79], [0.92, 0]] },
    parachute: { diameter: "20 in", deploy: "apogee" },
    airbrakes: { flap_area: "20 cm2", target: "800 ft", position: "395 mm", count: 3 },
    flight_computer: { accuracy: 9 },
    launch: { rail_length: "6 ft", elevation: "150 m", wind_speed: "5 mph" },
    goals: [{ metric: "apogee", type: "target", value: "800 ft", points_per_unit: 1 }, { metric: "flight_time", type: "window", range: ["37 s", "40 s"], points_per_unit: 4 }],
  };
  const { rocket: r, study: s } = importCrowConfig(cfg);
  assert.equal(r.stages[0].shape.fins[0].profile, "airfoil");
  assert.ok(Math.abs(r.stages[0].cg - 0.326) < 1e-9 && Math.abs(r.airbrakes.area - 0.002) < 1e-9);
  assert.ok(Math.abs(s.airbrakes.target - 800 * FT) < 1e-9 && s.flightComputer.accuracy === 9);
  assert.equal(s.goals[1].metric, "flightTime");
  assert.ok(Math.abs(s.site.windSpeed - 5 * 0.44704) < 1e-9 && Math.abs(r.recovery[0].diameter - 0.508) < 1e-9);
  const m = flyOne(prepare(r, s), s, nominalParams(s)).metrics;
  assert.ok(m.apogee > 200 && m.apogee < 300, "flies: " + m.apogee);
});

test("the bundled motor list matches the motor files", () => {
  const files = readdirSync(here("../web/crow/motors")).filter((f) => f.endsWith(".eng")).sort();
  const index = JSON.parse(readFileSync(here("../web/crow/motors/index.json"), "utf8"));
  assert.deepEqual(index.files.slice().sort(), files);
  for (const f of files) assert.ok(eng(f.replace(/\.eng$/, "")).totalImpulse > 0, f);
});
