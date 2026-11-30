// Goals and scoring. Every flight is scored against each goal:
//   miss      distance from the goal in the goal's own unit (0 when met)
//   points    pointsPerUnit x miss when the goal states points per unit,
//             otherwise weight x the miss as a percentage of the goal value
// A flight's score is the sum of its goal points: lower is better, 0 perfect.
// A "hard" goal collects no points: a flight that misses it fails.
//
// A goal: { metric, type, unit, value?, low?, high?, pointsPerUnit?, weight?, hard? }
// with value/low/high in `unit`. type: target, window, limit, maximize, minimize.
import { DIMS, DEFAULT_UNIT, parseQuantity, toUnit } from "./quantity.js";

export const METRICS = {
  apogee: ["length", "Apogee"],
  flightTime: ["time", "Flight time"],
  landingSpeed: ["speed", "Landing speed"],
  drift: ["length", "Landing drift"],
  railExitSpeed: ["speed", "Rail exit speed"],
  peakAcceleration: ["acceleration", "Peak acceleration"],
  maxSpeed: ["speed", "Max speed"],
  maxMach: ["number", "Max Mach"],
  stabilityMargin: ["calibers", "Stability margin"],
  airbrakeTravel: ["percent", "Airbrake travel used"],
  liftoffMass: ["mass", "Liftoff mass"],
  openingLoad: ["acceleration", "Parachute opening load"],
  deployAfterApogee: ["time", "Deployment after apogee"],
  maxAoa: ["angle", "Max angle of attack"],
};
export const GOAL_TYPES = ["target", "window", "limit", "maximize", "minimize"];

const fmtv = (x) => (Number.isInteger(x) ? String(x) : String(+x.toPrecision(4)));

export function describeGoal(g) {
  const name = METRICS[g.metric]?.[1] || g.metric;
  const u = g.unit ? ` ${g.unit}` : "";
  let text;
  if (g.type === "target") text = `${name} of ${fmtv(g.value)}${u}`;
  else if (g.type === "window") text = `${name} between ${fmtv(g.low)} and ${fmtv(g.high)}${u}`;
  else if (g.type === "limit") text = `${name} ` + [g.low != null ? `at least ${fmtv(g.low)}${u}` : null, g.high != null ? `at most ${fmtv(g.high)}${u}` : null].filter(Boolean).join(" and ");
  else text = `${g.type === "maximize" ? "Maximize" : "Minimize"} ${name.toLowerCase()} (stretch ${fmtv(g.value)}${u})`;
  if (g.hard) return text + " [must]";
  if (g.pointsPerUnit != null) return text + ` [${fmtv(g.pointsPerUnit)} pt per ${g.unit || "unit"}]`;
  if (g.weight != null && g.weight !== 1) return text + ` [weight ${fmtv(g.weight)}]`;
  return text;
}

// Check a goal and fill in its unit. Returns the problems found (empty if fine).
export function checkGoal(g) {
  const p = [];
  if (!METRICS[g.metric]) return [`unknown metric "${g.metric}"`];
  if (!GOAL_TYPES.includes(g.type)) return [`unknown goal type "${g.type}"`];
  const dim = METRICS[g.metric][0];
  if (g.unit == null) g.unit = DEFAULT_UNIT[dim];
  if (!(g.unit in DIMS[dim])) p.push(`"${g.unit}" isn't a unit of ${dim}`);
  const num = (x) => typeof x === "number" && Number.isFinite(x);
  if ((g.type === "target" || g.type === "maximize" || g.type === "minimize") && !num(g.value)) p.push("needs a value");
  if (g.type === "window" && !(num(g.low) && num(g.high) && g.low <= g.high)) p.push("needs a low and a high, low first");
  if (g.type === "limit" && !num(g.low) && !num(g.high)) p.push("needs a minimum or a maximum");
  if (g.hard && (g.type === "maximize" || g.type === "minimize")) p.push(`a ${g.type} goal can't be a must`);
  return p;
}

export function missOf(g, si) {
  if (si == null || !Number.isFinite(si)) return Infinity;
  const x = toUnit(si, METRICS[g.metric][0], g.unit);
  if (g.type === "target") return Math.abs(x - g.value);
  if (g.type === "window" || g.type === "limit") {
    let m = 0;
    if (g.low != null) m = Math.max(m, g.low - x);
    if (g.high != null) m = Math.max(m, x - g.high);
    return m;
  }
  if (g.type === "maximize") return Math.max(0, g.value - x);
  return Math.max(0, x - g.value);
}

export function pointsOf(g, si) {
  const miss = missOf(g, si);
  if (g.hard) return { miss, points: 0, hit: miss <= 1e-9 };
  if (g.pointsPerUnit != null) return { miss, points: g.pointsPerUnit * miss, hit: miss <= 1e-9 };
  let ref;
  if (g.type === "target" || g.type === "maximize" || g.type === "minimize") ref = Math.abs(g.value);
  else if (g.low != null && g.high != null) ref = Math.abs(toUnit(si, METRICS[g.metric][0], g.unit) < g.low ? g.low : g.high);
  else ref = Math.abs(g.low ?? g.high);
  const pct = ref > 0 ? (100 * miss) / ref : miss > 0 ? Infinity : 0;
  return { miss, points: (g.weight ?? 1) * pct, hit: miss <= 1e-9 };
}

// Score one flight's metrics: { total, failed, goals: [{miss, points, hit}] }
export function scoreFlight(goals, metrics) {
  let total = 0, failed = false;
  const out = [];
  for (const g of goals) {
    const s = pointsOf(g, metrics[g.metric]);
    out.push(s);
    if (g.hard) { if (!s.hit) failed = true; } else total += s.points;
  }
  return { total, failed, goals: out };
}

// ------------------------------------------------------------- plain words
// "800 ft apogee, 37 to 40 seconds, land under 20 ft/s, ARC scoring" -> goals.
// One clause at a time (split on new lines, ';', ',', '.' and 'and'): finds a
// number with a unit, picks the metric from the unit and the words, and the
// kind of goal from words like "under", "at least", "between ... and ...".
// Anything it can't place comes back as skipped, so it can be reworded.
const NUM = String.raw`(\d+(?:\.\d+)?)`;
const UNIT_WORDS = {
  ft: "ft", feet: "ft", foot: "ft", "'": "ft", m: "m", meter: "m", meters: "m", metre: "m", metres: "m", km: "km", mi: "mi", miles: "mi",
  s: "s", sec: "s", secs: "s", second: "s", seconds: "s", min: "min", minutes: "min", minute: "min",
  "ft/s": "ft/s", fps: "ft/s", "feet per second": "ft/s", "m/s": "m/s", mph: "mph", "km/h": "km/h", kph: "km/h",
  g: "g", gram: "g", grams: "g", oz: "oz", ounces: "oz", lb: "lb", lbs: "lb", pounds: "lb", kg: "kg",
  gs: "G", gees: "G", G: "G",
};
const DIMENSION = { ft: "length", m: "length", km: "length", mi: "length", s: "time", min: "time", "ft/s": "speed", "m/s": "speed", mph: "speed", "km/h": "speed", g: "mass", oz: "mass", lb: "mass", kg: "mass", G: "acceleration" };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const UNIT_RE = Object.keys(UNIT_WORDS).sort((a, b) => b.length - a.length).map(esc).join("|");
const qty = () => new RegExp(NUM + String.raw`\s*(` + UNIT_RE + String.raw`)(?![a-z])`, "i");
const rangeRe = () => new RegExp(NUM + String.raw`\s*(` + UNIT_RE + String.raw`)?\s*(?:-|–|to|and)\s*` + NUM + String.raw`\s*(` + UNIT_RE + String.raw`)(?![a-z])`, "i");
const pointsRe = () => new RegExp(NUM + String.raw`\s*(?:points?|pts?)\s*(?:per|/|a|an|each)\s*(` + UNIT_RE + String.raw`)(?![a-z])`, "gi");
const MAX_WORDS = /\b(under|below|less than|at most|no more than|max(?:imum)?|not (?:over|above|exceed)|slower than|within|lighter than|up to)\b|<=?/;
const MIN_WORDS = /\b(over|above|more than|at least|min(?:imum)?|faster than|no less than)\b|>=?/;
const HARD_WORDS = /\b(must|never|required|require|hard|has to|have to|cannot|can't|always|limit)\b/;

const unitOf = (w) => UNIT_WORDS[w] ?? UNIT_WORDS[w.toLowerCase()] ?? w.toLowerCase();
const massOrG = (clause, u) => (u === "g" && /\b(load|shock|pull|acceleration|jolt)\b/i.test(clause) ? "G" : u);

function metricFor(c, dim) {
  c = c.toLowerCase();
  if (dim === "length") return /drift|from the pad|of the pad|land(s|ing)? within|walk|recover/.test(c) ? "drift" : "apogee";
  if (dim === "time") return "flightTime";
  if (dim === "speed") {
    if (/rail|off the/.test(c)) return "railExitSpeed";
    if (/land|touch|descen|hit the ground|impact|under (the )?(chute|parachute)/.test(c)) return "landingSpeed";
    if (/top speed|max(imum)? speed|velocity|fast/.test(c)) return "maxSpeed";
    return "landingSpeed";
  }
  if (dim === "mass") return "liftoffMass";
  if (dim === "acceleration") return /open|shock|chute|parachute|egg|deploy/.test(c) ? "openingLoad" : "peakAcceleration";
  return null;
}

const spec = (metric, type, fields) => ({ metric, type, ...fields });
const q = (v, u) => ({ v: Number(v), u });

export function parseGoalText(text) {
  text = (text || "").trim();
  const arc = /\b(arc|tarc|american rocketry challenge)\b/i.test(text);
  text = text.replace(/(as high as possible|maximi[sz]e (?:the )?(?:altitude|apogee|height))\s*,\s*/gi, "$1 ");
  text = text.replace(new RegExp(String.raw`\b(between\s+` + NUM + String.raw`\s*(?:` + UNIT_RE + String.raw`)?\s+)and\b`, "gi"), "$1to");
  const clauses = text.split(/[\n;]|(?<!\d)[.,](?!\d)|,|\band\b/).map((c) => c.trim()).filter(Boolean);
  const goals = [], read = [], skipped = [];
  const loose = {};
  for (const clause of clauses) {
    if (!qty().test(clause.replace(pointsRe(), ""))) for (const m of clause.matchAll(pointsRe())) loose[DIMENSION[unitOf(m[2])] || ""] = Number(m[1]);
  }
  const seen = new Set();
  for (const clause of clauses) {
    const points = {};
    for (const m of clause.matchAll(pointsRe())) points[DIMENSION[unitOf(m[2])] || ""] = Number(m[1]);
    const body = clause.replace(pointsRe(), "");
    const low = body.toLowerCase();
    const hard = HARD_WORDS.test(low);
    let g = null;
    if (/as high as possible|maximi[sz]e (the )?(altitude|apogee|height)/.test(low)) {
      const m = body.match(qty());
      if (!m) { skipped.push(clause + "  (give a height to aim for, e.g. 'as high as possible, up to 3000 ft')"); continue; }
      g = spec("apogee", "maximize", { _v: q(m[1], unitOf(m[2])) });
    } else if (/minimi[sz]e (the )?drift|as close to the pad|least drift/.test(low)) {
      g = spec("drift", "minimize", { _v: q(0, "ft") });
    } else if (/\bmach\b/.test(low)) {
      const n = low.match(new RegExp(NUM));
      if (n) g = spec("maxMach", "limit", { _hi: q(n[1], "") });
    }
    if (!g) {
      const r = body.match(rangeRe());
      if (r && /between|from|window|to|-|–/i.test(body)) {
        const u2 = massOrG(body, unitOf(r[4])), u1 = r[2] ? massOrG(body, unitOf(r[2])) : u2;
        const dim = DIMENSION[u2], metric = dim && metricFor(body, dim);
        if (metric) g = spec(metric, "window", { _lo: q(r[1], u1), _hi: q(r[3], u2) });
      }
    }
    if (!g) {
      const m = body.match(qty());
      if (m) {
        const unit = massOrG(body, unitOf(m[2])), dim = DIMENSION[unit], metric = dim && metricFor(body, dim);
        if (metric) {
          const before = low.slice(0, m.index), val = q(m[1], unit);
          if (MAX_WORDS.test(before)) g = spec(metric, "limit", { _hi: val });
          else if (MIN_WORDS.test(before) || metric === "railExitSpeed") g = spec(metric, "limit", { _lo: val });
          else if (["landingSpeed", "drift", "liftoffMass", "openingLoad", "peakAcceleration", "maxSpeed"].includes(metric)) g = spec(metric, "limit", { _hi: val });
          else g = spec(metric, "target", { _v: val });
        }
      }
    }
    if (!g) {
      const onlyPoints = Object.keys(points).length && !qty().test(body);
      if (!onlyPoints && !/^(use )?(the )?(arc|tarc)( scoring| rules)?:?$/.test(low.trim())) skipped.push(clause);
      continue;
    }
    // units: everything in one unit (the first one written)
    const dim = METRICS[g.metric][0];
    const parts = [g._v, g._lo, g._hi].filter(Boolean);
    const unit = parts[0].u === "" ? "" : parts[0].u;
    const conv = (p) => (p.u === unit ? p.v : toUnit(parseQuantity(`${p.v} ${p.u}`, dim).si, dim, unit));
    const goal = { metric: g.metric, type: g.type, unit };
    if (g._v) goal.value = conv(g._v);
    if (g._lo) goal.low = conv(g._lo);
    if (g._hi) goal.high = conv(g._hi);
    if (g.type === "limit" && hard) goal.hard = true;
    if (g.metric === "railExitSpeed" || g.metric === "liftoffMass") goal.hard = true;
    const pdim = { apogee: "length", drift: "length", flightTime: "time" }[g.metric];
    if (!goal.hard) {
      if (pdim && points[pdim] != null) goal.pointsPerUnit = points[pdim];
      else if ((g.metric === "apogee" || g.metric === "flightTime") && loose[pdim] != null) goal.pointsPerUnit = loose[pdim];
      else if (arc && g.metric === "apogee") goal.pointsPerUnit = 1;
      else if (arc && g.metric === "flightTime") goal.pointsPerUnit = 4;
    }
    if (seen.has(g.metric)) { skipped.push(clause + "  (a second goal for the same thing; kept the first)"); continue; }
    const problems = checkGoal(goal);
    if (problems.length) { skipped.push(`${clause}  (${problems.join("; ")})`); continue; }
    seen.add(g.metric);
    goals.push(goal);
    read.push(describeGoal(goal));
  }
  return { goals, read, skipped, arcScoring: arc };
}
