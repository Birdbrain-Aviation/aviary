// A Crow run: many flights with flight-day variation, scored against the
// goals, checked for safety, and summarized.
import { sampleParams, VARIATION } from "./study.js";
import { prepare, flyOne } from "./flight.js";
import { METRICS, scoreFlight, describeGoal } from "./goals.js";
import { toUnit, DEFAULT_UNIT } from "./quantity.js";

export const MIN_RAIL_EXIT_SPEED = 15;   // m/s
export const MIN_STABILITY = 1.0;        // calibers

// Fly flights [from, to) of a study. Returns their params and metrics.
export function flyRange(rocket, study, from, to, prep = prepare(rocket, study)) {
  const params = [], metrics = [];
  for (let i = from; i < to; i++) {
    const p = sampleParams(study, i);
    params.push(p);
    metrics.push(flyOne(prep, study, p).metrics);
  }
  return { params, metrics };
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))] : NaN);
export function stats(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return { n: v.length, mean, sd: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length), min: v[0], p5: pct(v, 0.05), median: pct(v, 0.5), p95: pct(v, 0.95), max: v[v.length - 1] };
}

export function histogram(values, bins = 30) {
  const v = values.filter(Number.isFinite);
  if (!v.length) return null;
  let lo = Math.min(...v), hi = Math.max(...v);
  if (lo === hi) return { edges: [lo, hi], counts: [v.length] };
  const counts = new Array(bins).fill(0);
  for (const x of v) counts[Math.min(bins - 1, Math.floor(((x - lo) / (hi - lo)) * bins))]++;
  return { edges: Array.from({ length: bins + 1 }, (_, i) => lo + ((hi - lo) * i) / bins), counts };
}

// Safety checks every flight gets, whatever the goals say.
export function safety(prep, metrics) {
  const rail = metrics.map((m) => m.railExitSpeed);
  const ok = rail.map((v) => Number.isFinite(v) && v >= MIN_RAIL_EXIT_SPEED);
  const unsafe = ok.map((x) => !x);
  const checks = [{ name: "Rail exit speed", rule: `at least ${MIN_RAIL_EXIT_SPEED} m/s`, unit: "m/s",
    status: ok.every(Boolean) ? "pass" : "fail", passRate: ok.filter(Boolean).length / Math.max(1, ok.length), worst: Math.min(...rail.filter(Number.isFinite)) }];
  const st = prep.stability;
  const margin = st ? Math.min(st.marginLiftoff, st.marginBurnout) : prep.rocket.stability;
  const sm = { name: "Stability margin", unit: "cal", rule: `at least ${MIN_STABILITY} cal` + (st ? ` · from the shape: ${st.marginLiftoff.toFixed(2)} at liftoff, ${st.marginBurnout.toFixed(2)} at burnout` : " · typed in the rocket profile") };
  if (margin == null || !Number.isFinite(margin)) Object.assign(sm, { status: "not checked", passRate: null, worst: null });
  else {
    const good = margin >= MIN_STABILITY;
    Object.assign(sm, { status: good ? "pass" : "fail", passRate: good ? 1 : 0, worst: margin });
    if (!good) unsafe.fill(true);
  }
  checks.push(sm);
  const locked = metrics.filter((m) => m.stagesLockedOut > 0).length;
  if (prep.rocket.stages.some((s) => s.maxTilt > 0)) checks.push({ name: "Upper stage lit", rule: "the tilt lockout let it light", unit: "", status: locked ? "warn" : "pass", passRate: 1 - locked / Math.max(1, metrics.length), worst: null });
  return { checks, unsafe };
}

const ranks = (a) => { const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = new Array(a.length); o.forEach(([, i], k) => { r[i] = k; }); return r; };
function corr(a, b) {
  const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

// How much of the score spread each varied input explains (rank correlation
// squared, normalized): a guide to what to measure or control next.
export function sensitivity(params, totals) {
  const keep = totals.map((t, i) => (Number.isFinite(t) ? i : -1)).filter((i) => i >= 0);
  if (keep.length < 10) return [];
  const score = ranks(keep.map((i) => totals[i]));
  const rows = [];
  for (const name of Object.keys(VARIATION)) {
    const vals = keep.map((i) => params[i][name]);
    if (Math.max(...vals) - Math.min(...vals) <= 1e-12) continue;
    const r = corr(ranks(vals), score);
    rows.push({ parameter: name, label: VARIATION[name].label, correlation: r, r2: r * r });
  }
  const whole = rows.reduce((s, r) => s + r.r2, 0) || 1;
  for (const r of rows) { r.share = r.r2 / whole; delete r.r2; }
  return rows.sort((a, b) => b.share - a.share);
}

// Everything the page shows about a run.
export function summarize(rocket, study, params, metrics, prep = prepare(rocket, study)) {
  const goals = study.goals || [];
  const safe = safety(prep, metrics);
  const scored = metrics.map((m, i) => { const s = scoreFlight(goals, m); return { ...s, failed: s.failed || safe.unsafe[i] }; });
  const totals = scored.map((s) => s.total);
  const ok = scored.map((s) => !s.failed);
  const goalRows = goals.map((g, j) => {
    const dim = METRICS[g.metric][0];
    const vals = metrics.map((m) => toUnit(m[g.metric], dim, g.unit)).filter(Number.isFinite);
    const s = scored.map((x) => x.goals[j]);
    const fin = s.filter((x) => Number.isFinite(x.miss));
    return { description: describeGoal(g), metric: g.metric, unit: g.unit, hard: !!g.hard, type: g.type,
      hitRate: g.type === "target" ? null : s.filter((x) => x.hit).length / s.length,
      meanValue: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null,
      meanMiss: fin.length ? fin.reduce((a, x) => a + x.miss, 0) / fin.length : null,
      meanPoints: g.hard ? null : fin.length ? fin.reduce((a, x) => a + x.points, 0) / fin.length : null };
  });
  const unitFor = {};
  for (const g of goals) unitFor[g.metric] ??= g.unit;
  const metricRows = {};
  for (const [name, [dim, label]] of Object.entries(METRICS)) {
    const unit = unitFor[name] ?? DEFAULT_UNIT[dim];
    const s = stats(metrics.map((m) => toUnit(m[name], dim, unit)));
    if (s) metricRows[name] = { label, unit, ...s };
  }
  const okTotals = totals.filter((t, i) => ok[i] && Number.isFinite(t));
  const order = totals.map((t, i) => [ok[i] ? t : Infinity, i]).sort((a, b) => a[0] - b[0]);
  const notable = order.length ? { best: order[0][1], median: order[Math.floor((order.length - 1) / 2)][1], worst: order[order.length - 1][1] } : {};
  const faults = metrics.filter((m) => m.brakeFault > 0).length;
  return {
    flights: metrics.length, passRate: ok.filter(Boolean).length / Math.max(1, ok.length),
    score: stats(okTotals), scoreHistogram: histogram(okTotals), goals: goalRows, safety: safe.checks, metrics: metricRows,
    sensitivity: sensitivity(params, totals.map((t, i) => (ok[i] ? t : NaN))), notable, airbrakeFaults: faults,
    totals, ok,
  };
}

// The number iteration mode tries to lower: the average score, with unsafe
// flights and missed musts counted as a fixed penalty.
export function objective(rocket, study, metrics, penalty, prep = prepare(rocket, study)) {
  const safe = safety(prep, metrics);
  let sum = 0;
  metrics.forEach((m, i) => { const s = scoreFlight(study.goals || [], m); sum += s.failed || safe.unsafe[i] ? penalty : s.total; });
  return sum / Math.max(1, metrics.length);
}
