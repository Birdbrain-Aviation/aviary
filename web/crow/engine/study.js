// A Crow study: one of Aviary's rocket profiles, plus the goals, the launch
// site, how much flight day can vary, the flight computer's accuracy and the
// airbrake target. Saved as JSON in Documents/Aviary/Crow Studies.
import { rng } from "../../shared/js/sim.js";
import { hasShape, stackGeometry, dragCd } from "../../shared/js/aero.js";
import { finishMotor } from "../../shared/js/motors.js";

export const STUDY_VERSION = 2;

// Flight-day variation. Each is drawn uniformly per flight:
//   pct: +- percent of nominal; plusMinus: +- in its unit; range: [lo, hi].
export const VARIATION = {
  motorImpulse: { label: "Motor impulse", kind: "pct", unit: "%", help: "Motors vary from their published curve; a few percent is typical." },
  dryMass: { label: "Rocket mass", kind: "pct", unit: "%", help: "Paint, glue, wadding, and how well the scale was read." },
  drag: { label: "Drag", kind: "pct", unit: "%", help: "How far the real drag may be from the estimate." },
  windSpeed: { label: "Wind speed", kind: "range", unit: "m/s", help: "Ground wind over the day, measured about 2 m up." },
  windDir: { label: "Wind direction", kind: "plusMinus", unit: "°", help: "How far the wind swings from its usual direction." },
  railAngle: { label: "Rail angle", kind: "plusMinus", unit: "°", help: "Setting the rail by eye." },
  temperature: { label: "Temperature", kind: "plusMinus", unit: "°C", help: "Air temperature changes air density (and with it drag)." },
  parachuteCd: { label: "Parachute drag", kind: "pct", unit: "%", help: "How each canopy actually opens and flies." },
  airbrakeDrag: { label: "Airbrake drag", kind: "pct", unit: "%", help: "How well the flaps' drag is known." },
  motorDelay: { label: "Ejection delay", kind: "plusMinus", unit: "s", help: "Motor delay grains burn a little short or long." },
};

export function defaultStudy(rocket, site = {}) {
  return {
    crow: STUDY_VERSION, name: rocket ? rocket.name : "New study", rocketId: rocket ? rocket.id : null,
    site: { elevation: 0, tempC: 15, windSpeed: 3, windDir: 270, railLength: 1.5, railAngle: 0, railDir: 0, windShear: 1 / 7, windHeight: 2, turbulence: "light", ...site },
    goalText: "", goals: [],
    variation: { motorImpulse: 3, dryMass: 2, drag: 8, windSpeed: [0, 6], windDir: 30, railAngle: 1, temperature: 5, parachuteCd: 8, airbrakeDrag: 10, motorDelay: 0.5 },
    flightComputer: { accuracy: 8 },
    airbrakes: { target: 0, lockout: 0.2, failure: { stuckClosed: 0, stuckOpen: 0, frozen: 0 } },
    dragFromShape: true,
    flights: 500, seed: 1,
    optimize: { flights: 200, finMaterial: "fiberglass", vary: [], limits: { maxLiftoffMass: null, minStability: 1.5 } },
  };
}

// One flight's draw of every varied input (and the airbrake failure, if any).
export function sampleParams(study, index) {
  const R = rng((study.seed || 1) * 100003 + index * 7919 + 17);
  const v = study.variation || {};
  const s = study.site;
  const u = (a, b) => a + (b - a) * R();
  const pm = (x) => (x ? u(-x, x) : 0);
  const pct = (x) => 1 + (x ? u(-x, x) / 100 : 0);
  const ws = Array.isArray(v.windSpeed) ? v.windSpeed : [s.windSpeed, s.windSpeed];
  const p = {
    motorImpulse: pct(v.motorImpulse), dryMass: pct(v.dryMass), drag: pct(v.drag),
    windSpeed: Math.max(0, u(ws[0], ws[1])), windDir: s.windDir + pm(v.windDir),
    railAngle: (s.railAngle || 0) + pm(v.railAngle), temperature: s.tempC + pm(v.temperature),
    parachuteCd: pct(v.parachuteCd), airbrakeDrag: pct(v.airbrakeDrag), motorDelay: pm(v.motorDelay),
  };
  const f = study.airbrakes?.failure || {};
  const roll = R();
  let edge = 0;
  p.brakeFault = 0;
  for (const [code, k] of [[1, "stuckClosed"], [2, "stuckOpen"], [3, "frozen"]]) {
    const c = Number(f[k]) || 0;
    if (roll >= edge && roll < edge + c) p.brakeFault = code;
    edge += c;
  }
  p.freezeAfter = 0.3 + 3.7 * R();
  p.fcSeed = Math.floor(R() * 2 ** 31);
  return p;
}

// The nominal draw: everything at its usual value.
export function nominalParams(study) {
  const s = study.site;
  return { motorImpulse: 1, dryMass: 1, drag: 1, windSpeed: s.windSpeed, windDir: s.windDir, railAngle: s.railAngle || 0, temperature: s.tempC,
    parachuteCd: 1, airbrakeDrag: 1, motorDelay: 0, brakeFault: 0, freezeAfter: 1, fcSeed: 12345 };
}

// The rocket and site one flight sees.
export function applyParams(rocket, study, p) {
  const r = structuredClone(rocket);
  for (const s of r.stages) { s.dryMass *= p.dryMass; s.cd *= p.drag; }
  for (const d of r.recovery || []) {
    d.cd *= p.parachuteCd;
    if (d.deploy === "motor") d.delay = Math.max(0, (d.delay || 0) + p.motorDelay);
  }
  if (r.airbrakes) r.airbrakes = { ...r.airbrakes, cd: (r.airbrakes.cd ?? 1.2) * p.airbrakeDrag };
  const site = { ...study.site, windSpeed: p.windSpeed, windDir: p.windDir, railAngle: Math.abs(p.railAngle),
    railDir: p.railAngle < 0 ? ((study.site.railDir || 0) + 180) % 360 : study.site.railDir || 0, tempC: p.temperature };
  return { rocket: r, site, opts: { thrustScale: p.motorImpulse } };
}

// Keep each stage's cd equal to its stack's Cd at Mach 0.3 from the shape.
export function syncDrag(rocket, site = {}) {
  if (!hasShape(rocket)) return rocket;
  const r = { ...rocket, stages: rocket.stages.map((s) => ({ ...s, motorObj: s.motor ? finishMotor(s.motor) : null })) };
  rocket.stages.forEach((s, b) => { s.cd = +dragCd(stackGeometry(r, b), 0.3, (site.elevation || 0) + 300).toFixed(4); });
  return rocket;
}

// ---------------------------------------------------------------- import
// Crow 0.1.x configs (the Python version) -> an Aviary rocket profile + a study.
const UNITS = { m: 1, mm: 1e-3, cm: 0.01, in: 0.0254, ft: 0.3048, kg: 1, g: 1e-3, lb: 0.45359237, oz: 0.0283495, s: 1, "m/s": 1, "ft/s": 0.3048, mph: 0.44704,
  "kg m2": 1, "kgm2": 1, "lb in2": 2.9263965e-4, deg: 1, C: 1, um: 1e-6, "%": 1, m2: 1, cm2: 1e-4 };
function si(v, fallback = null) {
  if (v == null) return fallback;
  if (typeof v === "number") return v;
  const m = String(v).trim().match(/^([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*(.*)$/i);
  if (!m) return fallback;
  const u = m[2].replace(/\s+/g, " ").trim();
  if (u === "F") return (Number(m[1]) - 32) * 5 / 9;
  if (u === "K") return Number(m[1]) - 273.15;
  const f = UNITS[u] ?? UNITS[u.replace(/ /g, "")] ?? (u === "" ? 1 : null);
  return f == null ? fallback : Number(m[1]) * f;
}

export function importCrowConfig(cfg, motorFromName = () => null) {
  if (!cfg || cfg.crow !== 1 || !cfg.rocket) throw new Error("This isn't a Crow 0.1 config (it should start with \"crow\": 1).");
  const R = cfg.rocket, M = cfg.motor || {}, L = cfg.launch || {}, sh = R.shape || {};
  let motor = null;
  if (Array.isArray(M.thrust_curve)) motor = { name: M.name || "Motor", t: M.thrust_curve.map((p) => p[0]), f: M.thrust_curve.map((p) => p[1]),
    totalMass: si(M.total_mass), propMass: si(M.propellant_mass), diameter: si(M.diameter, 0), length: si(M.length, 0.1) };
  else motor = motorFromName(M.library || M.thrust_file || M.name);
  if (!motor) throw new Error(`Couldn't find the motor "${M.library || M.thrust_file || M.name}". Add its .eng file to the Motors folder and import again.`);
  const finsRaw = Array.isArray(sh.fins) ? sh.fins : sh.fins ? [sh.fins] : [];
  const length = si(R.length), D = si(R.diameter);
  const stage = {
    name: cfg.name || "Rocket", dryMass: si(R.mass), diameter: D, length, cd: typeof R.drag_coefficient === "number" ? R.drag_coefficient : 0.5,
    motor, motorCount: 1, ignition: "pad", ignitionDelay: 0, separation: "burnout",
  };
  if (R.cg) stage.cg = si(R.cg);
  if (R.inertia) stage.inertia = si(R.inertia);
  if (R.ballast) for (const b of Array.isArray(R.ballast) ? R.ballast : [R.ballast]) {
    const bm = si(b.mass, 0), bx = si(b.position, stage.cg);
    if (stage.cg != null) stage.cg = (stage.dryMass * stage.cg + bm * bx) / (stage.dryMass + bm);
    stage.dryMass += bm;
  }
  if (sh.nose) {
    stage.shape = {
      nose: { length: si(sh.nose.length), kind: String(sh.nose.kind || "ogive").replace(/[\s-]/g, "").toLowerCase().replace("tangent", "ogive") },
      transitions: (sh.transitions || []).map((t) => ({ at: si(t.from_nose), length: si(t.length), diameter: si(t.diameter) })),
      fins: finsRaw.map((f) => ({ count: f.count || 3, rootChord: si(f.root_chord), tipChord: si(f.tip_chord), span: si(f.span), sweep: si(f.sweep, Math.max(0, si(f.root_chord) - si(f.tip_chord))),
        fromBase: si(f.from_base, 0), thickness: si(f.thickness, 0.003), profile: f.profile || "rounded" })),
      finish: typeof sh.finish === "string" ? sh.finish : "normal", railButtons: sh.rail_buttons || 0,
    };
    if (sh.boattail) stage.shape.boattail = { length: si(sh.boattail.length), baseDiameter: si(sh.boattail.base_diameter) };
  }
  if (typeof R.stability_margin === "number") stage.stabilityTyped = R.stability_margin;
  const chutes = cfg.parachutes || (cfg.parachute ? [cfg.parachute] : []);
  const recovery = chutes.map((c, i) => {
    const trig = String(c.deploy || "motor");
    const alt = /^\d/.test(trig) ? si(trig) : null;
    const kind = chutes.length > 1 && i === 0 ? "drogue" : chutes.length > 1 ? "main" : "chute";
    return { id: `p${i + 1}`, name: c.name || (kind === "drogue" ? "Drogue" : "Main"), kind, diameter: si(c.diameter, 0.6), cd: c.drag_coefficient ?? 0.8,
      deploy: alt != null ? "altitude" : trig === "apogee" ? "apogee" : "motor", altitude: alt ?? 0, delay: trig === "motor" ? si(M.delay, 0) : si(c.lag, 0), time: 0,
      inflation: 0.5, fill: 8, swing: { flat: 22, dome: 14, elliptical: 9, cross: 6, toroidal: 5 }[c.type] ?? 12, pyro: i + 1 };
  });
  const rocket = { id: "crow_" + Math.random().toString(36).slice(2, 9), name: cfg.name || "Imported rocket", notes: "Imported from a Crow 0.1 config.",
    stages: [stage], recovery, descentBodyCd: 0.8, stability: R.stability_margin || 1.5 };
  const ab = cfg.airbrakes;
  const study = defaultStudy(rocket, {
    elevation: si(L.elevation, 0), tempC: si(L.temperature, 15), windSpeed: si(L.wind_speed, 0), railLength: si(L.rail_length, 1.5), railAngle: si(L.rail_angle, 0),
  });
  if (ab && ab.enabled !== false) {
    rocket.airbrakes = { enabled: true, name: "brake", area: si(ab.flap_area, 0.002), cd: ab.flap_cd ?? 1, travel: si(ab.full_travel_time, 0.3), position: si(ab.position, 0) || undefined, count: ab.count || 3 };
    study.airbrakes.target = si(ab.target, 0);
  }
  if (cfg.flight_computer?.accuracy) study.flightComputer.accuracy = cfg.flight_computer.accuracy;
  if (cfg.air?.turbulence) study.site.turbulence = cfg.air.turbulence;
  if (Array.isArray(cfg.goals)) study.goals = cfg.goals.map(importGoal).filter(Boolean);
  if (stage.shape && stage.cg != null && R.drag_coefficient == null) syncDrag(rocket, study.site);
  else study.dragFromShape = false;
  return { rocket, study };
}

function importGoal(g) {
  const map = { apogee: "apogee", flight_time: "flightTime", landing_speed: "landingSpeed", drift: "drift", rail_exit_speed: "railExitSpeed",
    peak_acceleration: "peakAcceleration", max_speed: "maxSpeed", max_mach: "maxMach", liftoff_mass: "liftoffMass", opening_load: "openingLoad" };
  const metric = map[g.metric];
  if (!metric) return null;
  const split = (v) => { const m = String(v).trim().match(/^([-+]?\d*\.?\d+)\s*(.*)$/); return m ? [Number(m[1]), m[2].trim()] : [Number(v), ""]; };
  const out = { metric, type: g.type };
  if (g.value != null) [out.value, out.unit] = split(g.value);
  if (g.stretch != null) [out.value, out.unit] = split(g.stretch);
  if (g.range) { [out.low, out.unit] = split(g.range[0]); [out.high] = split(g.range[1]); }
  if (g.min != null) [out.low, out.unit] = split(g.min);
  if (g.max != null) { const [v, u] = split(g.max); out.high = v; out.unit = out.unit || u; }
  if (out.unit === "g" && (metric === "openingLoad" || metric === "peakAcceleration")) out.unit = "G";
  if (g.points_per_unit != null) out.pointsPerUnit = g.points_per_unit;
  if (g.weight != null) out.weight = g.weight;
  if (g.hard) out.hard = true;
  return out;
}
