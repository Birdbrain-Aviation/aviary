// Crow — Monte Carlo design tool: flies a rocket profile hundreds of times
// with flight-day variation, scores it against your goals, and can improve
// the design by itself (iteration mode).
import { h, clear, toast, modal, numField, textField, selectField, checkField, seg, tabs, download, debounce, setTheme, appHeader, readFileText, pickFile, dropTarget, safeName, stamp, confirmBox } from "/shared/js/ui.js";
import { host, connectEvents, loadSettings } from "/shared/js/host.js";
import { display, fmt } from "/shared/js/units.js";
import { TimeChart } from "/shared/js/chart.js";
import { FlightAnimation, phasesFromSamples } from "/shared/js/flightviz.js";
import { loadRockets, saveRockets, uid, describeRocket } from "/shared/js/rockets.js";
import { parseMotorFile, motorToJSON, finishMotor } from "/shared/js/motors.js";
import { TURBULENCE } from "/shared/js/sim.js";
import { hasShape, stackGeometry, dragBreakdown, dragCurves, FINISH_LABEL, NOSE_KINDS, FIN_PROFILES } from "/shared/js/aero.js";
import { defaultStudy, VARIATION, syncDrag, importCrowConfig, nominalParams, STUDY_VERSION } from "./engine/study.js";
import { parseGoalText, describeGoal, checkGoal, METRICS, GOAL_TYPES } from "./engine/goals.js";
import { DIMS, DEFAULT_UNIT } from "./engine/quantity.js";
import { summarize } from "./engine/runs.js";
import { prepare, flyOne } from "./engine/flight.js";
import { Optimizer, candidates, FIN_MATERIALS, CANOPY_CD } from "./engine/optimize.js";
import { FlightPool } from "./pool.js";

const DEFAULTS = { theme: "day", units: "imperial", last: null, tab: "rocket", workers: 0 };
const TABS = [["rocket", "Rocket"], ["day", "Flight day"], ["goals", "Goals"], ["results", "Results"], ["iterate", "Iteration"]];
const ACCURACY_WORDS = ["", "a rough first build", "a rough first build", "untested", "untested", "decent", "decent", "well tested", "well tested", "tuned and flown", "ideal"];
const FAULT_LABEL = { stuckClosed: "Flaps stuck closed", stuckOpen: "Flaps stuck open", frozen: "Flaps freeze part way" };

let set, D, pool;
const C = { store: null, study: null, path: null, studies: [], motors: [], result: null, running: false, opt: null, prepKey: null, prep: null, nominal: null };
const ui = {};

async function main() {
  set = await loadSettings(DEFAULTS);
  D = display(set.units);
  setTheme(set.theme);
  connectEvents();
  C.store = await loadRockets(host);
  build();
  loadMotors();
  await refreshStudies();
  if (set.last && C.studies.some((f) => f.path === set.last)) await openStudy(set.last).catch(() => newStudy(false));
  else newStudy(false);
  window.addEventListener("focus", reloadRockets);
}

// ------------------------------------------------------------------ units
// Lengths on a rocket in in/mm, masses in oz/g, everything else as Aviary shows it.
const imp = () => set.units === "imperial";
const UNIT = {
  len: () => (imp() ? ["in", 0.0254, 3] : ["mm", 0.001, 1]),
  long: () => (imp() ? ["ft", 0.3048, 1] : ["m", 1, 2]),
  alt: () => (imp() ? ["ft", 0.3048, 0] : ["m", 1, 0]),
  mass: () => (imp() ? ["oz", 0.028349523125, 2] : ["g", 0.001, 0]),
  big: () => (imp() ? ["lb", 0.45359237, 2] : ["kg", 1, 3]),
  wind: () => (imp() ? ["mph", 0.44704, 1] : ["m/s", 1, 1]),
  area: () => (imp() ? ["in²", 0.00064516, 2] : ["cm²", 1e-4, 1]),
  inertia: () => ["kg·m²", 1, 4],
  cal: () => ["cal", 1, 2],
  s: () => ["s", 1, 2],
  deg: () => ["°", 1, 1],
};
const show = (si, kind, d) => { const [, f, dd] = UNIT[kind](); return si == null || !Number.isFinite(si) ? "–" : fmt(si / f, d ?? dd); };
const unitOf = (kind) => UNIT[kind]()[0];
const tidy = (x) => (x == null || !Number.isFinite(x) ? "" : Number(x.toPrecision(5)));
// numeric field in display units over an SI value
const inUnit = (si, kind) => { const [, f, d] = UNIT[kind](); return si == null || !Number.isFinite(si) ? "" : Number((si / f).toFixed(d)); };
function qf(label, si, kind, onSet, opts = {}) {
  const [u, f] = UNIT[kind]();
  return numField(label, inUnit(si, kind), u, (v) => onSet(v == null ? null : v * f), opts);
}
const tempF = (c) => (imp() ? c * 9 / 5 + 32 : c);
const tempC = (x) => (imp() ? (x - 32) * 5 / 9 : x);
const tempUnit = () => (imp() ? "°F" : "°C");
const metricLabel = (m) => METRICS[m]?.[1] || m;

// ------------------------------------------------------------------ layout
function build() {
  const app = document.getElementById("app");
  ui.sub = h("span");
  const tools = [
    seg([["imperial", "ft"], ["metric", "m"]], set.units, (v) => { set.units = v; set.save(); D = display(v); ui.anim?.setUnits(D); render(); }),
    seg([["day", "Day"], ["night", "Night"]], set.theme, (v) => { set.theme = v; set.save(); setTheme(v); }),
    h("button", { class: "btn primary", onclick: () => newStudy(true) }, "New study"),
  ];
  app.append(appHeader("crow", "Crow", ui.sub, tools));
  const dz = h("div", { class: "dropzone" }, h("b", null, "Drop files here"), h("div", null, "A Crow 0.1 config (.json), a saved study, or motor files (.eng, .rse)"));
  dropTarget(dz, (files) => files.forEach(importFile));
  ui.list = h("div", { class: "lib-list" });
  const lib = h("aside", { class: "lib", "aria-label": "Studies" },
    h("div", { class: "lib-tools" },
      h("button", { class: "btn small", onclick: async () => { const f = await pickFile(".json,.eng,.rse,.txt"); if (f) importFile(f); } }, "Import…"),
      h("button", { class: "btn small ghost", title: "Show Crow's folder in File Explorer", onclick: () => host.reveal("crow").catch((e) => toast(e.message, "fault")) }, "Folder")),
    dz, ui.list);
  ui.main = h("section", { class: "main" });
  app.append(h("main", { class: "crow app-body" }, lib, ui.main));
}

async function refreshStudies() {
  try { C.studies = (await host.list("crow")).files.filter((f) => !f.dir && /\.json$/i.test(f.name) && !/^\./.test(f.name)); }
  catch { C.studies = []; }
  C.studies.sort((a, b) => new Date(b.modified) - new Date(a.modified));
  renderList();
}

function renderList() {
  clear(ui.list);
  ui.list.append(h("div", { class: "lib-group" }, "Studies"));
  if (!C.studies.length) ui.list.append(h("div", { class: "lib-empty" }, "Studies you save appear here."));
  for (const f of C.studies) {
    const d = new Date(f.modified);
    ui.list.append(h("button", { class: "lib-item" + (C.path === f.path ? " on" : ""), title: f.path, onclick: () => openStudy(f.path).catch((e) => toast(e.message, "fault")) },
      h("div", { class: "nm" }, f.name.replace(/\.json$/i, "")),
      h("div", { class: "dt" }, `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`)));
  }
}

// ------------------------------------------------------------------ rockets and motors
const rocket = () => C.store.rockets.find((r) => r.id === C.study?.rocketId) || null;
const saveRocketsSoon = debounce(() => saveRockets(host, C.store).catch((e) => toast("Couldn't save the rocket: " + e.message, "fault")), 500);
let rocketsDirty = false;
function rocketChanged(redraw = true) {
  const r = rocket();
  if (r && C.study.dragFromShape && hasShape(r)) syncDrag(r, C.study.site);
  rocketsDirty = true;
  saveRocketsSoon();
  setTimeout(() => { rocketsDirty = false; }, 900);
  C.prepKey = null;
  if (redraw) render(); else renderHead();
}
async function reloadRockets() {
  if (rocketsDirty || C.running || C.opt?.running) return;
  try {
    const s = await loadRockets(host);
    if (JSON.stringify(s.rockets) !== JSON.stringify(C.store.rockets)) { C.store = s; C.prepKey = null; render(); }
  } catch { /* keep what we have */ }
}

async function loadMotors() {
  const out = [];
  try {
    const idx = await (await fetch("motors/index.json")).json();
    await Promise.all(idx.files.map(async (name) => {
      try { for (const m of parseMotorFile(name, await (await fetch("motors/" + name)).text())) out.push({ ...m, from: "Starter set" }); } catch { /* skip */ }
    }));
  } catch { /* no bundled set */ }
  try {
    const files = (await host.list("motors")).files.filter((x) => !x.dir && /\.(eng|rse|txt)$/i.test(x.name));
    for (const f of files) { try { for (const m of parseMotorFile(f.name, await host.read("motors", f.path))) out.push({ ...m, from: "Motors folder" }); } catch { /* skip */ } }
  } catch { /* none */ }
  out.sort((a, b) => a.totalImpulse - b.totalImpulse);
  C.motors = out;
}
const motorLabel = (m) => `${m.manufacturer ? m.manufacturer + " " : ""}${m.name}`;
// Motors that fit the bottom stage's mount: same diameter, not much longer.
function fittingMotors(r) {
  const cur = r.stages[0].motor;
  if (!cur || !(cur.diameter > 0)) return [];
  return C.motors.filter((m) => Math.abs(m.diameter - cur.diameter) < 0.0015 && (!(cur.length > 0) || !(m.length > 0) || m.length <= cur.length * 1.12 + 0.005));
}

function chooseMotor(stage) {
  const cur = stage.motor;
  let onlyFit = !!(cur?.diameter > 0), q = "";
  const listBox = h("div", { style: { maxHeight: "420px", overflow: "auto" } });
  const fill = () => {
    clear(listBox);
    const ql = q.toLowerCase();
    const ms = C.motors.filter((m) => (!onlyFit || Math.abs(m.diameter - cur.diameter) < 0.0015) && (!ql || motorLabel(m).toLowerCase().includes(ql)));
    if (!ms.length) { listBox.append(h("p", { class: "note" }, "No motors match. Drop .eng or .rse files on Crow's window to add them to your Motors folder.")); return; }
    const tb = h("tbody");
    for (const m of ms) tb.append(h("tr", { style: { cursor: "pointer" }, onclick: () => { stage.motor = motorToJSON(m); dlg.close(); rocketChanged(); } },
      h("td", null, h("b", null, m.name), h("div", { class: "note" }, m.manufacturer || m.from)),
      h("td", { class: "r num" }, `${fmt(m.totalImpulse, 0)} N·s`), h("td", { class: "r num" }, `${fmt(m.avgThrust, 0)} N`), h("td", { class: "r num" }, `${fmt(m.burnTime, 1)} s`),
      h("td", { class: "r num" }, `${fmt(m.diameter * 1000, 0)} mm`), h("td", { class: "r num" }, show(m.totalMass, "big") + " " + unitOf("big"))));
    listBox.append(h("table", { class: "data" }, h("thead", null, h("tr", null, h("th", null, "Motor"), h("th", { class: "r" }, "Impulse"), h("th", { class: "r" }, "Avg thrust"), h("th", { class: "r" }, "Burn"), h("th", { class: "r" }, "Diameter"), h("th", { class: "r" }, "Mass"))), tb));
  };
  const body = h("div", { class: "col" },
    h("div", { class: "row" },
      textField("Search", "", (v) => { q = v; fill(); }, { live: true, placeholder: "K480, AeroTech…" }),
      cur?.diameter > 0 ? checkField(`Only ${fmt(cur.diameter * 1000, 0)} mm motors`, onlyFit, (v) => { onlyFit = v; fill(); }) : null,
      h("div", { class: "spacer" }),
      h("button", { class: "btn small", onclick: async () => { const f = await pickFile(".eng,.rse,.txt"); if (f) { await importFile(f); fill(); } } }, "Add a motor file…")),
    listBox,
    h("p", { class: "note" }, "The starter set comes with Crow (thrust curves from RocketPy and ThrustCurve.org). Motor files you add go to Documents/Aviary/Motors, which Mockingbird uses too."));
  const dlg = modal({ title: `Motor for ${stage.name}`, body, wide: true });
  fill();
}

// ------------------------------------------------------------------ studies
const defaultName = (r) => (r ? `${r.name.replace(/^Example:\s*/, "")} study` : "New study");
function newStudy(ask) {
  const r = C.store.rockets.find((x) => x.id === C.store.selected) || C.store.rockets[0];
  const s = defaultStudy(r, { ...C.store.site });
  s.name = defaultName(r);
  if (r?.targetApogee > 0) { s.goalText = `apogee ${Math.round(r.targetApogee / 0.3048)} ft`; s.goals = parseGoalText(s.goalText).goals; s.airbrakes.target = r.airbrakes?.enabled ? r.targetApogee : 0; }
  C.study = s; C.path = null; C.result = null; C.prepKey = null; stopIteration();
  // saved on its first change, so picking another rocket first names it after that one
  if (ask) toast("New study started from " + (r?.name || "a blank rocket") + ". Pick another rocket at the top if you like.");
  render(); renderList();
}

async function openStudy(path) {
  const s = JSON.parse(await host.read("crow", path));
  if (!s || !s.crow) throw new Error("That file isn't a Crow study.");
  const base = defaultStudy(null);
  C.study = { ...base, ...s, site: { ...base.site, ...s.site }, variation: { ...base.variation, ...s.variation }, airbrakes: { ...base.airbrakes, ...s.airbrakes, failure: { ...base.airbrakes.failure, ...s.airbrakes?.failure } },
    optimize: { ...base.optimize, ...s.optimize, limits: { ...base.optimize.limits, ...s.optimize?.limits } }, crow: STUDY_VERSION };
  C.path = path; C.result = null; C.prepKey = null; stopIteration();
  set.last = path; set.save();
  render(); renderList();
}

let saving = null;
async function saveStudy() {
  if (!C.study) return;
  const text = JSON.stringify(C.study, null, 1);
  try {
    if (!C.path) {
      saving ??= host.write("crow", (safeName(C.study.name) || "Study") + ".json", text, true).then((r) => { C.path = r.path; set.last = r.path; set.save(); return refreshStudies(); }).finally(() => { saving = null; });
      await saving;
    } else await host.write("crow", C.path, text);
  } catch (e) { toast("Couldn't save the study: " + e.message, "fault"); }
}
const saveStudySoon = debounce(saveStudy, 700);
function studyChanged(redraw = false) { C.prepKey = null; saveStudySoon(); if (redraw) render(); else renderHead(); }

async function importFile(file) {
  try {
    const text = await readFileText(file);
    if (/\.(eng|rse|txt)$/i.test(file.name)) {
      const ms = parseMotorFile(file.name, text);
      await host.write("motors", safeName(file.name) || "motor.eng", text);
      await loadMotors();
      toast(`Added ${ms.map((m) => m.name).join(", ")} to your Motors folder.`, "go");
      return;
    }
    const cfg = JSON.parse(text);
    if (cfg.crow === 1) {
      const byName = (name) => { const n = String(name || "").replace(/\.(eng|rse)$/i, "").toLowerCase(); return C.motors.find((m) => m.name.toLowerCase() === n || `${m.manufacturer}_${m.name}`.toLowerCase() === n) || null; };
      const { rocket: r, study } = importCrowConfig(cfg, byName);
      r.id = uid(); study.rocketId = r.id;
      C.store.rockets.push(r); C.store.selected = r.id;
      await saveRockets(host, C.store);
      C.study = study; C.path = null; C.result = null; C.prepKey = null;
      await saveStudy();
      toast(`Imported ${r.name}: the rocket is now a shared profile (Mockingbird and Heron see it too) and the rest is a Crow study.`, "go", 7000);
      render();
    } else if (cfg.crow) {
      const r = await host.write("crow", safeName(file.name), text, true);
      await refreshStudies(); await openStudy(r.path);
    } else throw new Error("not a Crow config or study");
  } catch (e) { toast(`Couldn't import ${file.name}: ${e.message}`, "fault", 8000); }
}

// ------------------------------------------------------------------ the main view
function getPrep() {
  const r = rocket();
  if (!r) return null;
  const key = JSON.stringify([r, C.study.site]);
  if (key !== C.prepKey) {
    C.prepKey = key;
    try { C.prep = prepare(r, C.study); C.prepError = null; } catch (e) { C.prep = null; C.prepError = e.message; }
    C.nominal = null;
    nominalSoon();
  }
  return C.prep;
}
const nominalSoon = debounce(() => {
  const p = C.prep;
  if (!p) return;
  try { C.nominal = flyOne(p, C.study, nominalParams(C.study)).metrics; } catch { C.nominal = null; }
  renderHead();
}, 250);

function render() {
  if (!C.study) return;
  clear(ui.main);
  ui.sub.textContent = C.study.name;
  const r = rocket();
  ui.head = h("div");
  const rocketSel = selectField("Rocket", r?.id || "", [...(r ? [] : [["", "Pick a rocket…"]]), ...C.store.rockets.map((x) => [x.id, x.name])], (id) => {
    if (C.study.name === defaultName(r)) C.study.name = defaultName(C.store.rockets.find((x) => x.id === id));
    C.study.rocketId = id; C.store.selected = id; saveRocketsSoon(); C.result = null; stopIteration(); studyChanged(true);
  });
  ui.main.append(h("div", { class: "study-head" },
    h("div", { class: "name" }, textField("Study", C.study.name, (v) => { C.study.name = v || "Study"; ui.sub.textContent = C.study.name; saveStudySoon(); })),
    rocketSel,
    h("span", { class: "note" }, r ? describeRocket(r) : "Rocket profiles are shared with Mockingbird and Heron."),
    h("div", { class: "spacer" }),
    h("button", { class: "btn", onclick: () => download((safeName(C.study.name) || "study") + ".json", JSON.stringify(C.study, null, 1), "application/json") }, "Export study")),
    ui.head);
  renderHead();
  ui.tabs = tabs(TABS, set.tab, (v) => { set.tab = v; set.save(); renderTab(); });
  ui.body = h("div", { class: "tab-body" });
  ui.main.append(ui.tabs, ui.body);
  renderTab();
}

function stat(k, v, unit, d) { return h("div", { class: "stat" }, h("div", { class: "k" }, k), h("div", { class: "v num" }, v, unit ? h("small", null, unit) : null), d ? h("div", { class: "d muted" }, d) : null); }

function renderHead() {
  if (!ui.head) return;
  clear(ui.head);
  const r = rocket();
  if (!r) { ui.head.append(h("div", { class: "stat-strip" }, stat("Rocket", "none"))); return; }
  const p = getPrep();
  if (!p) { ui.head.append(h("div", { class: "verdict" }, "This rocket can't be flown yet: " + (C.prepError || "check its motor and masses."))); return; }
  const st = p.stability;
  const margin = st ? Math.min(st.marginLiftoff, st.marginBurnout) : r.stability;
  const m0 = r.stages[0].motorObj || (r.stages[0].motor && finishMotor(r.stages[0].motor));
  const tw = m0 ? (m0.avgThrust * (r.stages[0].motorCount || 1)) / (p.liftoffMass * 9.80665) : null;
  ui.head.append(h("div", { class: "stat-strip" },
    stat("Liftoff mass", show(p.liftoffMass, "big"), unitOf("big")),
    stat("Motor", r.stages.map((s) => s.motor?.name || "–").join(" + ")),
    stat("Thrust to weight", tw ? fmt(tw, 1) : "–", ":1"),
    stat("Stability", margin != null && Number.isFinite(margin) ? fmt(margin, 2) : "–", "cal", st ? "from the shape" : "typed in the profile"),
    stat("Drag (Cd)", fmt(r.stages[0].cd, 2), "", p.shape && C.study.dragFromShape ? "from the shape" : "typed in the profile"),
    stat("Nominal apogee", C.nominal ? D.fmtAlt(C.nominal.apogee) : "…", D.altUnit, "no variation, nominal wind"),
    stat("Goals", String((C.study.goals || []).length), "", C.result ? `last run: ${fmt(100 * C.result.summary.passRate, 0)}% pass` : "not run yet")));
}

function renderTab() {
  stopAnim();
  clear(ui.body);
  if (!rocket()) { ui.body.append(h("div", { class: "empty" }, h("b", null, "Pick a rocket for this study"), h("div", null, "Crow flies Aviary's shared rocket profiles. Make or edit them here or in Mockingbird."))); return; }
  ({ rocket: tabRocket, day: tabDay, goals: tabGoals, results: tabResults, iterate: tabIterate }[set.tab] || tabRocket)();
}

function panel(title, ...children) {
  const head = h("div", { class: "panel-head" }, h("span", { class: "panel-title" }, title));
  return h("div", { class: "panel" }, head, h("div", { class: "panel-body" }, ...children));
}
function panelX(title, extra, ...children) {
  const head = h("div", { class: "panel-head" }, h("span", { class: "panel-title" }, title), extra);
  return h("div", { class: "panel" }, head, h("div", { class: "panel-body" }, ...children));
}

// ------------------------------------------------------------------ Rocket tab
function tabRocket() {
  const r = rocket(), p = getPrep();
  const left = h("div"), right = h("div");
  ui.body.append(h("div", { class: "cols" }, left, right));

  // profile drawing
  if (hasShape(r) && p?.stability) {
    const st = p.stability;
    left.append(panelX("Profile", h("span", { class: "legend-key note" }, h("span", null, h("i", { style: { borderColor: "var(--d-alt)" } }), "CG at liftoff"), h("span", null, h("i", { style: { borderColor: "var(--orange)" } }), "CP (low speed)")),
      drawProfile(st),
      h("p", { class: "note" }, `Length ${show(st.L, "len", 1)} ${unitOf("len")}, diameter ${show(st.D, "len", 2)} ${unitOf("len")}. CG ${show(st.cgLiftoff, "len", 1)} ${unitOf("len")} from the nose at liftoff (${show(st.cgBurnout, "len", 1)} at burnout), CP ${show(st.cp, "len", 1)} ${unitOf("len")}. Margin ${fmt(st.marginLiftoff, 2)} cal at liftoff, ${fmt(st.marginBurnout, 2)} cal at burnout.`)));
    left.append(dragPanel(r));
  } else {
    left.append(panel("Shape", h("div", { class: "no-shape" },
      h("b", null, "This profile has no shape yet"),
      h("div", null, "With a nose, fins and a center of gravity for each stage, Crow (and Mockingbird and Heron) work out stability, drag at every speed and the rocket's rotation from the shape, instead of using one typed-in drag number. Without one, Crow still flies it as a point with the profile's Cd."),
      h("button", { class: "btn primary", onclick: () => { addShape(r); rocketChanged(); } }, "Add a shape to every stage"))));
  }
  left.append(dragSyncPanel(r));

  // stages
  r.stages.slice().reverse().forEach((s) => right.append(stageCard(r, s)));
  right.append(recoveryPanel(r), airbrakePanel(r));
}

function addShape(r) {
  const top = r.stages.length - 1;
  r.stages.forEach((s, k) => {
    const D0 = s.diameter || 0.054, L = s.length > 0 ? s.length : 18 * D0;
    s.length = L;
    if (!(s.cg > 0)) s.cg = +(0.55 * L).toFixed(3);
    if (!s.shape) s.shape = {
      ...(k === top ? { nose: { length: +(4.5 * D0).toFixed(3), kind: "ogive" } } : {}),
      transitions: [], fins: [{ count: 3, rootChord: +(2 * D0).toFixed(3), tipChord: +(0.8 * D0).toFixed(3), span: +(1.6 * D0).toFixed(3), sweep: +(1.2 * D0).toFixed(3), fromBase: 0, thickness: 0.003, profile: "rounded" }],
      finish: "normal", railButtons: 2,
    };
  });
}

function drawProfile(st) {
  const g = st.geometry;
  const W = 900, H = 190, pad = 26;
  const sx = (W - 2 * pad) / g.L;
  const maxR = Math.max(g.D / 2, ...g.fins.map((f) => f.span + g.radiusAt(Math.min(g.L - 1e-6, f.xLe + f.root * 0.5))));
  const s = Math.min(sx, (H / 2 - 22) / maxR);
  const X = (x) => pad + x * s, Y = (y) => H / 2 - y * s;
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const svg = el("svg", { class: "profile", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Side view of the rocket" });
  svg.append(el("line", { class: "axis", x1: pad - 10, x2: W - pad + 10, y1: H / 2, y2: H / 2 }));
  for (const f of g.fins) {
    const rb = g.radiusAt(Math.min(g.L - 1e-6, f.xLe + 1e-4)), rb2 = g.radiusAt(Math.min(g.L - 1e-6, f.xLe + f.root - 1e-4));
    for (const sgn of [1, -1]) svg.append(el("polygon", { class: "fin", points: [[f.xLe, rb], [f.xLe + f.sweep, rb + f.span], [f.xLe + f.sweep + f.tip, rb2 + f.span], [f.xLe + f.root, rb2]].map(([x, y]) => `${X(x)},${Y(sgn * y)}`).join(" ") }));
  }
  let d = "";
  const n = g.xs.length;
  for (let i = 0; i < n; i += 2) d += `${i ? "L" : "M"}${X(g.xs[i]).toFixed(1)},${Y(g.rs[i]).toFixed(1)}`;
  for (let i = n - 1; i >= 0; i -= 2) d += `L${X(g.xs[i]).toFixed(1)},${Y(-g.rs[i]).toFixed(1)}`;
  svg.append(el("path", { class: "body", d: d + "Z" }));
  for (const seg of g.segs.slice(1)) { const rr = g.radiusAt(seg.x0); svg.append(el("line", { class: "joint", x1: X(seg.x0), x2: X(seg.x0), y1: Y(rr + 4 / s), y2: Y(-rr - 4 / s) })); }
  const cg = X(st.cgLiftoff), cp = X(st.cp), cy = H / 2, R = 7;
  svg.append(el("circle", { class: "cg", cx: cg, cy, r: R }), el("path", { class: "cgq", d: `M${cg},${cy}L${cg + R},${cy}A${R},${R} 0 0 1 ${cg},${cy + R}ZM${cg},${cy}L${cg - R},${cy}A${R},${R} 0 0 1 ${cg},${cy - R}Z` }));
  svg.append(el("circle", { class: "cp", cx: cp, cy, r: R }), el("circle", { class: "cpd", cx: cp, cy, r: 2.5 }));
  const t1 = el("text", { x: cg, y: H - 6, "text-anchor": "middle" }); t1.textContent = "CG";
  const t2 = el("text", { x: cp, y: H - 6, "text-anchor": "middle" }); t2.textContent = "CP";
  svg.append(t1, t2);
  return svg;
}

const DRAG_PART = { friction: "Skin friction", pressure: "Nose and body pressure", fore: "Nose and body pressure", base: "Base", fins: "Fin pressure", finPressure: "Fin pressure", buttons: "Rail buttons", launchLug: "Rail buttons", transitions: "Shoulders and boattails", wave: "Wave drag" };
function dragPanel(r) {
  const g = stackGeometry(r, 0);
  const alt = (C.study.site.elevation || 0) + 300;
  const bd = dragBreakdown(g, 0.3, alt);
  const motorD = r.stages[0].motor?.diameter || 0;
  const cur = dragCurves(g, alt, motorD);
  const chartBox = h("div", { style: { height: "200px", position: "relative" } });
  const bars = h("div", { class: "bars" });
  for (const part of bd.parts.sort((a, b) => b.cd - a.cd)) bars.append(h("span", null, DRAG_PART[part.name] || part.name[0].toUpperCase() + part.name.slice(1)), h("div", { class: "bar" }, h("div", { style: { width: `${100 * part.share}%` } })), h("span", { class: "pct" }, fmt(part.cd, 3)));
  const p = panelX("Drag from the shape", h("span", { class: "note" }, `Cd ${fmt(bd.cd, 3)} at Mach 0.3, motor off`), bars, h("div", { class: "sub-title" }, "Drag coefficient against speed"), chartBox);
  requestAnimationFrame(() => {
    const ch = new TimeChart(chartBox, { xLabel: "Mach", xUnit: "", yLabel: "Cd", legend: true, ariaLabel: "Drag coefficient against Mach number" });
    const keep = cur.mach.map((m, i) => i).filter((i) => cur.mach[i] >= 0.05 && cur.mach[i] <= 2.5);
    ch.addSeries({ id: "off", label: "Coasting", color: "--d-alt", digits: 3, x: keep.map((i) => cur.mach[i]), y: keep.map((i) => cur.off[i]) });
    ch.addSeries({ id: "on", label: "Motor burning", color: "--orange", digits: 3, x: keep.map((i) => cur.mach[i]), y: keep.map((i) => cur.on[i]) });
    ui.charts.push(ch);
  });
  return p;
}

function dragSyncPanel(r) {
  const shape = hasShape(r);
  return panel("Drag",
    checkField("Keep each stage's Cd in step with the shape", C.study.dragFromShape, (v) => { C.study.dragFromShape = v; if (v) rocketChanged(); else studyChanged(true); }, { title: "Crow sets each stage's Cd (at Mach 0.3) from its shape, so the curve against speed and the typed-in number agree." }),
    h("p", { class: "note" }, shape
      ? "With a shape, the simulator uses a drag curve against speed (motor on and off), scaled so it matches each stage's Cd at Mach 0.3. Turn this off to keep a Cd you measured (from a flight in Heron, say) and only borrow the curve's shape."
      : "Without a shape, the simulator uses each stage's Cd as it is."));
}

function stageCard(r, s) {
  const k = r.stages.indexOf(s), top = r.stages.length - 1;
  const shape = s.shape;
  const lock = C.study.dragFromShape && hasShape(r);
  const card = h("div", { class: "stage-card" });
  card.append(h("h3", null, r.stages.length > 1 ? s.name : "Rocket", h("span", { class: "spacer" }), k === 0 ? h("span", { class: "note" }, "bottom stage") : null));
  const m = s.motor;
  card.append(h("div", { class: "motor-line" },
    h("b", null, m ? m.name : "No motor"),
    m ? h("span", { class: "note" }, `${m.manufacturer || ""} ${fmt(finishMotor(m).totalImpulse, 0)} N·s · ${fmt((m.diameter || 0) * 1000, 0)} mm`) : null,
    h("div", { class: "spacer" }),
    h("button", { class: "btn small", onclick: () => chooseMotor(s) }, "Choose motor…")));
  const cdField = numField("Cd", s.cd, "", (v) => { s.cd = v; rocketChanged(false); }, { step: 0.01, title: lock ? "Set from the shape (see Drag)" : "" });
  if (lock) cdField.input.disabled = true;
  card.append(h("div", { class: "grid-form" },
    qf("Dry mass (no motor)", s.dryMass, "mass", (v) => { s.dryMass = Math.max(0.001, v || 0.001); rocketChanged(false); }),
    qf("CG from its top", s.cg, "len", (v) => { s.cg = v; rocketChanged(false); }, { title: "Where the stage balances without its motor, measured from its top (the nose tip on the top stage)." }),
    qf("Length", s.length, "len", (v) => { s.length = v; rocketChanged(false); }),
    qf("Diameter", s.diameter, "len", (v) => { s.diameter = v; rocketChanged(false); }),
    cdField,
    qf("Pitch inertia (optional)", s.inertia, "inertia", (v) => { s.inertia = v || undefined; rocketChanged(false); }, { title: "Without it Crow estimates one from the mass and length." }),
    numField("Motors in the mount", s.motorCount || 1, "", (v) => { s.motorCount = Math.max(1, Math.round(v || 1)); rocketChanged(); }, { min: 1, step: 1 })));
  if (!shape) {
    card.append(h("div", { class: "note", style: { marginTop: "8px" } }, "No shape. ", h("button", { class: "btn small", onclick: () => { addShape(r); rocketChanged(); } }, "Add a shape")));
    return card;
  }
  if (k === top) {
    shape.nose ??= { length: 4.5 * s.diameter, kind: "ogive" };
    card.append(h("div", { class: "sub-title" }, "Nose"), h("div", { class: "grid-form" },
      qf("Nose length", shape.nose.length, "len", (v) => { shape.nose.length = v; rocketChanged(); }),
      selectField("Nose shape", shape.nose.kind || "ogive", NOSE_KINDS, (v) => { shape.nose.kind = v; rocketChanged(); }),
      selectField("Surface finish", shape.finish || "normal", Object.entries(FINISH_LABEL), (v) => { shape.finish = v; rocketChanged(); }),
      numField("Rail buttons", shape.railButtons || 0, "", (v) => { shape.railButtons = Math.max(0, Math.round(v || 0)); rocketChanged(); }, { step: 1, min: 0 })));
  } else {
    card.append(h("div", { class: "grid-form", style: { marginTop: "8px" } },
      selectField("Surface finish", shape.finish || "normal", Object.entries(FINISH_LABEL), (v) => { shape.finish = v; rocketChanged(); }),
      numField("Rail buttons", shape.railButtons || 0, "", (v) => { shape.railButtons = Math.max(0, Math.round(v || 0)); rocketChanged(); }, { step: 1, min: 0 })));
  }
  // fins
  const L = unitOf("len");
  const fins = shape.fins ||= [];
  const ft = h("tbody");
  fins.forEach((f, i) => {
    const cell = (key, kind = "len") => { const [, fac] = UNIT[kind](); return h("td", null, h("input", { type: "number", step: "any", value: inUnit(f[key], kind), "aria-label": key, onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v)) { f[key] = v * fac; rocketChanged(); } } })); };
    ft.append(h("tr", null,
      h("td", null, h("input", { type: "number", step: 1, min: 1, value: f.count || 3, "aria-label": "count", onchange: (e) => { f.count = Math.max(1, Math.round(Number(e.target.value) || 3)); rocketChanged(); } })),
      cell("rootChord"), cell("tipChord"), cell("span"), cell("sweep"), cell("fromBase"), cell("thickness"),
      h("td", null, h("select", { onchange: (e) => { f.profile = e.target.value; rocketChanged(); } }, FIN_PROFILES.map(([v, t]) => h("option", { value: v, selected: v === (f.profile || "rounded") }, t)))),
      h("td", null, h("button", { class: "btn small ghost", title: "Remove this fin set", onclick: () => { fins.splice(i, 1); rocketChanged(); } }, "✕"))));
  });
  card.append(h("div", { class: "sub-title" }, `Fins (${L})`),
    h("div", { style: { overflowX: "auto" } }, h("table", { class: "data tight" }, h("thead", null, h("tr", null, ...["Count", "Root", "Tip", "Span", "Sweep", "From base", "Thickness", "Edges", ""].map((x) => h("th", null, x)))), ft)),
    h("button", { class: "btn small", style: { marginTop: "6px" }, onclick: () => { fins.push({ count: 3, rootChord: 2 * s.diameter, tipChord: 0.8 * s.diameter, span: 1.6 * s.diameter, sweep: 1.2 * s.diameter, fromBase: 0, thickness: 0.003, profile: "rounded" }); rocketChanged(); } }, "Add a fin set"));
  // shoulders and boattail
  const tr = shape.transitions ||= [];
  const tt = h("tbody");
  tr.forEach((t, i) => {
    const cell = (key) => h("td", null, h("input", { type: "number", step: "any", value: inUnit(t[key], "len"), onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v)) { t[key] = v * UNIT.len()[1]; rocketChanged(); } } }));
    tt.append(h("tr", null, cell("at"), cell("length"), cell("diameter"), h("td", null, h("button", { class: "btn small ghost", onclick: () => { tr.splice(i, 1); rocketChanged(); } }, "✕"))));
  });
  card.append(h("div", { class: "sub-title" }, `Diameter changes (${L}, from the stage top)`),
    tr.length ? h("table", { class: "data tight" }, h("thead", null, h("tr", null, h("th", null, "Starts at"), h("th", null, "Length"), h("th", null, "Diameter after"), h("th", null, ""))), tt) : h("div", { class: "note" }, "None: the body is one diameter."),
    h("div", { class: "row", style: { marginTop: "6px" } },
      h("button", { class: "btn small", onclick: () => { tr.push({ at: 0.5 * (s.length || 1), length: 0.05, diameter: s.diameter * 1.3 }); rocketChanged(); } }, "Add a shoulder"),
      shape.boattail ? null : h("button", { class: "btn small", onclick: () => { shape.boattail = { length: 1.2 * s.diameter, baseDiameter: 0.75 * s.diameter }; rocketChanged(); } }, "Add a boattail")));
  if (shape.boattail) card.append(h("div", { class: "grid-form", style: { marginTop: "8px" } },
    qf("Boattail length", shape.boattail.length, "len", (v) => { shape.boattail.length = v; rocketChanged(); }),
    qf("Base diameter", shape.boattail.baseDiameter, "len", (v) => { shape.boattail.baseDiameter = v; rocketChanged(); }),
    h("div", { class: "field" }, h("span", null, " "), h("button", { class: "btn small ghost", onclick: () => { delete shape.boattail; rocketChanged(); } }, "Remove boattail"))));
  card.append(h("div", { class: "row", style: { marginTop: "10px" } }, h("div", { class: "spacer" }),
    h("button", { class: "btn small ghost danger", onclick: async () => { if (await confirmBox("Remove the shape?", "The stage keeps its mass, CG and Cd, and flies with the typed-in Cd again.", "Remove", "danger")) { delete s.shape; rocketChanged(); } } }, "Remove this stage's shape")));
  return card;
}

function recoveryPanel(r) {
  const rec = r.recovery || [];
  const tb = h("tbody");
  rec.forEach((d) => {
    const num = (key, kind, step = "any") => { const [, fac] = kind ? UNIT[kind]() : [0, 1]; return h("td", null, h("input", { type: "number", step, value: kind ? inUnit(d[key] ?? 0, kind) : tidy(d[key] ?? 0), onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v)) { d[key] = v * fac; rocketChanged(false); } } })); };
    tb.append(h("tr", null, h("td", null, h("b", null, d.name), h("div", { class: "note" }, d.deploy === "altitude" ? `at ${D.fmtAlt(d.altitude)} ${D.altUnit}` : d.deploy === "apogee" ? "at apogee" : d.deploy === "motor" ? "motor ejection" : d.deploy)),
      num("diameter", "len"), num("cd", null, 0.01),
      h("td", null, h("select", { onchange: (e) => { d.type = e.target.value; d.cd = CANOPY_CD[d.type]; rocketChanged(); } }, h("option", { value: "", selected: !d.type }, "—"), Object.keys(CANOPY_CD).map((c) => h("option", { value: c, selected: d.type === c }, c)))),
      num("swing", null, 1), num("fill", null, 0.5)));
  });
  return panel("Recovery",
    rec.length ? h("div", { style: { overflowX: "auto" } }, h("table", { class: "data tight" }, h("thead", null, h("tr", null, h("th", null, "Device"), h("th", null, `Diameter (${unitOf("len")})`), h("th", null, "Cd"), h("th", null, "Canopy"), h("th", { title: "How far the rocket swings under it, degrees. 0 for no swing." }, "Swing (°)"), h("th", { title: "Fill time is this many diameters of travel. 0 uses the profile's inflation time." }, "Fill"))), tb))
      : h("div", { class: "note" }, "No recovery devices."),
    h("p", { class: "note" }, "Deployment events and pyro channels are edited in Mockingbird; both apps share this profile."));
}

function airbrakePanel(r) {
  const ab = r.airbrakes ||= { enabled: false, name: "brake", area: 0.004, cd: 1.2, travel: 0.4 };
  const body = [checkField("This rocket has airbrakes", ab.enabled, (v) => { ab.enabled = v; rocketChanged(); })];
  if (ab.enabled) body.push(h("div", { class: "grid-form", style: { marginTop: "8px" } },
    qf("Flap area (all open)", ab.area, "area", (v) => { ab.area = v; rocketChanged(false); }),
    numField("Flap Cd", ab.cd ?? 1.2, "", (v) => { ab.cd = v; rocketChanged(false); }, { step: 0.05 }),
    numField("Full travel", ab.travel ?? 0.4, "s", (v) => { ab.travel = v; rocketChanged(false); }, { step: 0.05, title: "Time for the flaps to go from closed to open." }),
    qf("Position from the nose", ab.position, "len", (v) => { ab.position = v || undefined; rocketChanged(false); }, { title: "Optional: with a position and a shape, open flaps move the CP back." })),
    h("p", { class: "note" }, "The airbrake target and failure chances are on the Flight day tab."));
  return panel("Airbrakes", ...body);
}

// ------------------------------------------------------------------ Flight day tab
function tabDay() {
  const s = C.study, site = s.site, v = s.variation, fc = s.flightComputer, ab = s.airbrakes;
  const r = rocket();
  const ch = () => studyChanged(false);
  const siteP = panel("Launch site",
    h("div", { class: "grid-form" },
      qf("Elevation", site.elevation, "long", (x) => { site.elevation = x || 0; ch(); }),
      numField("Temperature", tidy(tempF(site.tempC)), tempUnit(), (x) => { site.tempC = tempC(x ?? 15); ch(); }),
      qf("Wind (nominal)", site.windSpeed, "wind", (x) => { site.windSpeed = x || 0; ch(); }),
      numField("Wind from", site.windDir, "°", (x) => { site.windDir = x || 0; ch(); }, { title: "The direction the wind comes from: 270 is a west wind." }),
      qf("Rail length", site.railLength, "long", (x) => { site.railLength = x || 1; ch(); }),
      numField("Rail tilt", site.railAngle || 0, "°", (x) => { site.railAngle = x || 0; ch(); }),
      numField("Rail tilted toward", site.railDir || 0, "°", (x) => { site.railDir = x || 0; ch(); }),
      selectField("Gusts and turbulence", site.turbulence || "calm", Object.keys(TURBULENCE).map((k) => [k, k[0].toUpperCase() + k.slice(1)]), (x) => { site.turbulence = x; ch(); }),
      numField("Wind shear exponent", site.windShear ?? 1 / 7, "", (x) => { site.windShear = x ?? 0; ch(); }, { step: 0.01, title: "How wind grows with height: 1/7 (0.14) over open fields, 0 for the same wind at every height." }),
      qf("Wind measured at", site.windHeight ?? 2, "long", (x) => { site.windHeight = x || 2; ch(); })));
  const vf = h("div", { class: "grid-form" });
  for (const [key, spec] of Object.entries(VARIATION)) {
    if (key === "airbrakeDrag" && !r?.airbrakes?.enabled) continue;
    if (key === "windSpeed") {
      const [lo, hi] = Array.isArray(v.windSpeed) ? v.windSpeed : [site.windSpeed, site.windSpeed];
      vf.append(qf("Wind, lowest", lo, "wind", (x) => { v.windSpeed = [x || 0, Math.max(x || 0, (v.windSpeed || [0, 0])[1])]; ch(); }, { title: spec.help }),
        qf("Wind, highest", hi, "wind", (x) => { v.windSpeed = [(v.windSpeed || [0, 0])[0], x || 0]; ch(); }, { title: spec.help }));
    } else vf.append(numField(spec.label + (spec.kind === "pct" ? " ±" : spec.kind === "plusMinus" ? " ±" : ""), v[key] ?? 0, spec.unit, (x) => { v[key] = x || 0; ch(); }, { title: spec.help, min: 0 }));
  }
  const varP = panel("How much flight day varies", h("p", { class: "note", style: { marginTop: 0 } }, "Each flight draws every one of these at random within its range (hover a field for what it covers). The same flight number always gets the same draw, so two designs are compared on the same days."), vf);
  const accLbl = h("span", { class: "note" });
  const setAcc = () => { accLbl.textContent = `${fc.accuracy}/10: ${ACCURACY_WORDS[fc.accuracy] || ""}`; };
  setAcc();
  const slider = h("input", { type: "range", min: 1, max: 10, step: 1, value: fc.accuracy, style: { width: "100%", accentColor: "var(--orange)" }, "aria-label": "Flight computer accuracy", oninput: (e) => { fc.accuracy = Number(e.target.value); setAcc(); }, onchange: ch });
  const fcP = panel("Flight computer",
    h("div", { class: "row" }, h("b", null, "Accuracy"), h("div", { class: "spacer" }), accLbl), slider,
    h("p", { class: "note" }, "How well the flight computer knows its altitude and speed, how much it lags, and how good its drag model is. 10 is perfect; 1 is a noisy first build. It decides deployments, staging and airbrakes from what it measures, not from the true flight."),
    r?.airbrakes?.enabled ? h("div", null,
      h("div", { class: "sub-title" }, "Airbrakes"),
      h("div", { class: "grid-form" },
        qf("Aim for apogee", ab.target || null, "alt", (x) => { ab.target = x || 0; ch(); }, { title: "Leave empty to keep the flaps closed." }),
        numField("Wait after burnout", ab.lockout ?? 0.2, "s", (x) => { ab.lockout = x ?? 0.2; ch(); }, { step: 0.1 }),
        ...Object.entries(FAULT_LABEL).map(([k, lbl]) => numField(lbl, tidy(100 * (ab.failure[k] || 0)), "%", (x) => { ab.failure[k] = Math.max(0, (x || 0) / 100); ch(); }, { min: 0, step: 0.5, title: "Chance per flight" })))) : null);
  const runP = panel("Runs",
    h("div", { class: "grid-form" },
      numField("Flights per run", s.flights, "", (x) => { s.flights = Math.max(10, Math.round(x || 500)); ch(); }, { step: 50, min: 10 }),
      numField("Seed", s.seed, "", (x) => { s.seed = Math.max(1, Math.round(x || 1)); ch(); }, { step: 1, min: 1, title: "Change it for a fresh set of flight days." })),
    h("p", { class: "note" }, "500 flights give averages good to about ±1%. More flights narrow it further; each takes a few hundredths of a second."));
  ui.body.append(h("div", { class: "cols" }, h("div", null, siteP, varP), h("div", null, fcP, runP)));
}

// ------------------------------------------------------------------ Goals tab
function tabGoals() {
  const s = C.study;
  const ta = h("textarea", { class: "goal-text", placeholder: "e.g. apogee 820 ft, flight time between 41 and 44 s, land under 20 ft/s, drift under 1500 ft", "aria-label": "Goals in plain words" });
  ta.value = s.goalText || "";
  ta.addEventListener("change", () => { s.goalText = ta.value; saveStudySoon(); });
  const readBox = h("div");
  const listBox = h("div");
  const read = () => {
    s.goalText = ta.value;
    const res = parseGoalText(ta.value);
    s.goals = res.goals;
    clear(readBox);
    if (res.read.length) readBox.append(h("div", { class: "sub-title" }, "Read as"), h("ul", { class: "read-list" }, res.read.map((x) => h("li", null, x))));
    if (res.skipped.length) readBox.append(h("div", { class: "sub-title" }, "Not understood (edit or add these below)"), h("ul", { class: "read-list skipped" }, res.skipped.map((x) => h("li", null, x))));
    if (res.arcScoring) readBox.append(h("p", { class: "note" }, "ARC scoring: one point per foot off the altitude target, four per tenth of a second off the time window."));
    studyChanged(false); drawGoals();
  };
  const drawGoals = () => {
    clear(listBox);
    const gs = s.goals ||= [];
    if (!gs.length) { listBox.append(h("p", { class: "note" }, "No goals yet. Crow still flies the rocket and reports everything, but nothing is scored.")); return; }
    const tb = h("tbody");
    gs.forEach((g, i) => {
      const dim = METRICS[g.metric]?.[0];
      const units = dim ? Object.keys(DIMS[dim]) : [""];
      const val = (key) => h("input", { type: "number", step: "any", value: g[key] ?? "", style: { width: "84px" }, onchange: (e) => { g[key] = e.target.value === "" ? undefined : Number(e.target.value); commit(); } });
      const err = checkGoal(g).join("; ");
      tb.append(h("tr", null,
        h("td", null, h("select", { onchange: (e) => { g.metric = e.target.value; const d2 = METRICS[g.metric][0]; if (!DIMS[d2][g.unit]) g.unit = DEFAULT_UNIT[d2]; commit(true); } }, Object.entries(METRICS).map(([k, [, lbl]]) => h("option", { value: k, selected: k === g.metric }, lbl)))),
        h("td", null, h("select", { onchange: (e) => { g.type = e.target.value; commit(true); } }, GOAL_TYPES.map((t) => h("option", { value: t, selected: t === g.type }, t)))),
        h("td", null, g.type === "window" ? h("span", { class: "row" }, val("low"), "to", val("high")) : g.type === "limit" ? h("span", { class: "row" }, val("low"), "to", val("high")) : val("value")),
        h("td", null, h("select", { onchange: (e) => { g.unit = e.target.value; commit(); } }, units.map((u) => h("option", { value: u, selected: u === g.unit }, u || "—")))),
        h("td", null, h("input", { type: "number", step: "any", value: g.pointsPerUnit ?? "", placeholder: "—", style: { width: "70px" }, title: "Points per unit off. Empty: points are the miss as a percentage of the goal, times its weight.", onchange: (e) => { g.pointsPerUnit = e.target.value === "" ? undefined : Number(e.target.value); commit(); } })),
        h("td", null, h("input", { type: "number", step: "any", value: g.weight ?? 1, style: { width: "56px" }, onchange: (e) => { g.weight = Number(e.target.value) || 1; commit(); } })),
        h("td", null, h("input", { type: "checkbox", checked: !!g.hard, title: "A must: a flight that misses it fails", onchange: (e) => { g.hard = e.target.checked; commit(true); } })),
        h("td", { class: err ? "" : "muted" }, err ? h("span", { style: { color: "var(--fault)" } }, err) : describeGoal(g)),
        h("td", null, h("button", { class: "btn small ghost", onclick: () => { gs.splice(i, 1); commit(true); } }, "✕"))));
    });
    listBox.append(h("table", { class: "data" }, h("thead", null, h("tr", null, ...["What", "Kind", "Value", "Unit", "Points / unit", "Weight", "Must", "Reads as", ""].map((x) => h("th", null, x)))), tb));
  };
  const commit = (redraw = false) => { studyChanged(false); if (redraw) drawGoals(); };
  drawGoals();
  ui.body.append(h("div", { class: "col", style: { gap: "12px", maxWidth: "1150px" } },
    h("div", null, panel("Goals in plain words",
      h("p", { class: "note", style: { marginTop: 0 } }, "Write what a good flight looks like, separated by commas or lines. Crow understands targets (\"apogee 820 ft\"), windows (\"flight time between 41 and 44 s\"), limits (\"land under 20 ft/s\", \"at least 15 m/s off the rail\"), \"as high as possible, up to 3000 ft\", points (\"1 point per foot\") and musts (\"must land under 25 ft/s\"). Write \"ARC\" for the American Rocketry Challenge scoring."),
      ta, h("div", { class: "row", style: { marginTop: "8px" } }, h("button", { class: "btn primary", onclick: read }, "Read goals"), h("span", { class: "note" }, "Replaces the list below.")), readBox)),
    h("div", null, panelX("Goal list", h("button", { class: "btn small", onclick: () => { (s.goals ||= []).push({ metric: "apogee", type: "target", unit: imp() ? "ft" : "m", value: 0, weight: 1 }); commit(true); } }, "Add a goal"),
      listBox, h("p", { class: "note" }, "Lower scores are better; 0 is a perfect flight. Results show each goal's hit rate and average miss.")))));
}

// ------------------------------------------------------------------ Results tab
const resultKey = () => JSON.stringify([rocket(), C.study.site, C.study.variation, C.study.flightComputer, C.study.airbrakes, C.study.goals, C.study.flights, C.study.seed, C.study.dragFromShape]);

async function runStudy() {
  const r = rocket();
  if (!r || C.running) return;
  if (!getPrep()) { toast("This rocket can't be flown yet: " + (C.prepError || "check it on the Rocket tab."), "fault"); return; }
  if (C.opt?.running) { toast("Stop the iteration first: both use the same flight workers.", "caution"); return; }
  for (const g of C.study.goals || []) { const e = checkGoal(g); if (e.length) { toast(`Goal "${describeGoal(g)}": ${e.join("; ")}`, "fault"); return; } }
  pool ||= new FlightPool(set.workers > 0 ? set.workers : undefined);
  C.running = true; pool.cancelled = false;
  renderTab();
  const n = C.study.flights, t0 = performance.now();
  const rk = structuredClone(r), st = structuredClone(C.study), key = resultKey();
  try {
    const { params, metrics } = await pool.run(rk, st, n, (done) => { if (ui.bar) ui.bar.style.width = `${(100 * done) / n}%`; if (ui.runLbl) ui.runLbl.textContent = `${done} of ${n} flights`; });
    const prep = prepare(rk, st);
    C.result = { summary: summarize(rk, st, params, metrics, prep), params, metrics, rocket: rk, study: st, prep, key, when: new Date(), secs: (performance.now() - t0) / 1000 };
    C.replay = "best";
  } catch (e) {
    if (e.message !== "cancelled") toast("The run failed: " + e.message, "fault", 8000);
  } finally {
    C.running = false; pool.cancelled = false;
    renderHead(); if (set.tab === "results") renderTab();
  }
}

function tabResults() {
  const R = C.result;
  ui.bar = h("div");
  ui.runLbl = h("span", { class: "note" }, C.running ? "starting…" : R ? `${R.summary.flights} flights in ${fmt(R.secs, 1)} s, ${R.when.toLocaleTimeString()}` : `${C.study.flights} flights, ${pool?.size || Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1))} at a time`);
  ui.body.append(h("div", { class: "run-bar" },
    C.running ? h("button", { class: "btn danger", onclick: () => { pool.cancelled = true; } }, "Stop") : h("button", { class: "btn primary", onclick: runStudy }, R ? "Run again" : "Run the study"),
    h("div", { class: "progress" }, ui.bar), ui.runLbl,
    R && !C.running ? h("button", { class: "btn", onclick: saveFlightsCSV }, "Save flights as CSV") : null));
  if (C.running) { ui.body.append(h("p", { class: "note" }, "Flying… the window stays usable; switch tabs if you like.")); return; }
  if (!R) { ui.body.append(h("div", { class: "empty" }, h("b", null, "Nothing flown yet"), h("div", null, "Run the study to fly the rocket on many flight days, score it against your goals and check it for safety."))); return; }
  const S = R.summary;
  if (R.key !== resultKey()) ui.body.append(h("div", { class: "verdict" }, "These results are from before your latest changes. Run again to update them."));
  const unsafe = S.safety.filter((c) => c.status === "fail");
  ui.body.append(h("div", { class: "verdict" + (unsafe.length ? "" : S.passRate > 0.95 ? " good" : "") },
    unsafe.length ? `Not safe to fly as it is: ${unsafe.map((c) => c.name.toLowerCase()).join(" and ")} below the minimum. Flights that fail a safety check count as failed.`
      : `${fmt(100 * S.passRate, 1)}% of flights passed every must and safety check.` + (S.score ? ` Average score ${fmt(S.score.mean, 1)} (median ${fmt(S.score.median, 1)}; lower is better).` : "")));
  const m = S.metrics;
  const tile = (k, v, u, cls = "") => h("div", { class: "tile " + cls }, h("div", { class: "k" }, k), h("div", { class: "v num" }, v, u ? h("small", null, u) : null));
  const altM = R.metrics.map((x) => x.apogee);
  const altS = { mean: altM.reduce((a, b) => a + b, 0) / altM.length };
  altS.sd = Math.sqrt(altM.reduce((a, b) => a + (b - altS.mean) ** 2, 0) / altM.length);
  const p95 = (arr) => { const v = arr.filter(Number.isFinite).sort((a, b) => a - b); return v[Math.floor(0.95 * (v.length - 1))]; };
  ui.body.append(h("div", { class: "tiles result-tiles" },
    tile("Passed", fmt(100 * S.passRate, 1), "%", S.passRate > 0.95 ? "good" : S.passRate < 0.7 ? "bad" : "warn"),
    tile("Average score", S.score ? fmt(S.score.mean, 1) : "–"),
    tile("Apogee", D.fmtAlt(altS.mean), D.altUnit), tile("Apogee spread (1σ)", D.fmtAlt(altS.sd), D.altUnit),
    tile("Drift, 95% within", D.fmtDist(p95(R.metrics.map((x) => x.drift)))),
    tile("Landing speed, 95%", D.fmtVel(p95(R.metrics.map((x) => x.landingSpeed)), 1), D.velUnit),
    tile("Rail exit, slowest", D.fmtVel(Math.min(...R.metrics.map((x) => x.railExitSpeed).filter(Number.isFinite)), 0), D.velUnit),
    R.rocket.airbrakes?.enabled ? tile("Airbrake faults", String(S.airbrakeFaults), "flights") : tile("Max Mach", m.maxMach ? fmt(m.maxMach.mean, 2) : "–")));

  const left = h("div"), right = h("div");
  ui.body.append(h("div", { class: "cols", style: { marginTop: "12px" } }, left, right));
  // goals
  if (S.goals.length) {
    const tb = h("tbody");
    for (const g of S.goals) tb.append(h("tr", null, h("td", null, g.description, g.hard ? h("span", { class: "pill caution", style: { marginLeft: "6px" } }, "must") : null),
      h("td", { class: "r num" }, g.hitRate == null ? "–" : fmt(100 * g.hitRate, 1) + "%"),
      h("td", { class: "r num" }, g.meanValue == null ? "–" : `${fmt(g.meanValue, 1)} ${g.unit}`),
      h("td", { class: "r num" }, g.meanMiss == null ? "–" : `${fmt(g.meanMiss, 1)} ${g.unit}`),
      h("td", { class: "r num" }, g.meanPoints == null ? "–" : fmt(g.meanPoints, 1))));
    left.append(panel("Goals", h("table", { class: "data" }, h("thead", null, h("tr", null, h("th", null, "Goal"), h("th", { class: "r" }, "Hit"), h("th", { class: "r" }, "Average"), h("th", { class: "r" }, "Average miss"), h("th", { class: "r" }, "Points"))), tb)));
  }
  // histograms
  if (S.scoreHistogram && S.goals.length) left.append(panel("Scores (lower is better)", histogram(S.scoreHistogram, (x) => fmt(x, 0), S.score?.mean)));
  const apoUnit = S.metrics.apogee?.unit || (imp() ? "ft" : "m");
  const apoVals = R.metrics.map((x) => x.apogee / DIMS.length[apoUnit]);
  left.append(panel(`Apogee (${apoUnit})`, histogram(histo(apoVals), (x) => fmt(x, 0), apoVals.reduce((a, b) => a + b, 0) / apoVals.length)));
  // replay
  ui.animBox = h("div", { style: { height: "100%" } });
  const which = seg([["best", "Best"], ["median", "Median"], ["worst", "Worst"]], C.replay || "best", (v) => { C.replay = v; replay(); });
  ui.replayNote = h("span", { class: "note" });
  left.append(h("div", { class: "panel anim-panel" }, h("div", { class: "panel-head" }, h("span", { class: "panel-title" }, "Watch a flight"), which, ui.replayNote), h("div", { class: "panel-body" }, ui.animBox)));
  requestAnimationFrame(replay);
  // safety
  right.append(panel("Safety checks", h("ul", { class: "checks" }, S.safety.map((c) => h("li", { class: c.status === "pass" ? "" : c.status === "fail" ? "fail" : c.status === "warn" ? "warn" : "skip" },
    h("b", null, `${c.name}: ${c.status}`), h("span", null, `${c.rule}` + (c.passRate != null && c.passRate < 1 ? ` · ${fmt(100 * c.passRate, 1)}% of flights pass` : "") + (c.worst != null && c.unit === "m/s" ? ` · slowest ${D.fmtVel(c.worst, 1)} ${D.velUnit}` : "")))))));
  // sensitivity
  if (S.sensitivity.length) {
    const bars = h("div", { class: "bars" });
    for (const row of S.sensitivity.slice(0, 8)) bars.append(h("span", null, row.label), h("div", { class: "bar" }, h("div", { style: { width: `${100 * row.share}%` } })), h("span", { class: "pct" }, fmt(100 * row.share, 0) + "%"));
    right.append(panel("What moves the score most", bars, h("p", { class: "note" }, "Share of the score's spread each varied input explains (rank correlation). Measure or control the top ones to tighten the results.")));
  }
  // metrics table
  const tb = h("tbody");
  for (const [k, row] of Object.entries(S.metrics)) {
    if (["liftoffMass", "airbrakeTravel"].includes(k) && row.sd < 1e-9) continue;
    const d = row.unit === "" ? 2 : Math.abs(row.median) < 10 ? 2 : Math.abs(row.median) < 100 ? 1 : 0;
    tb.append(h("tr", null, h("td", null, row.label), h("td", { class: "muted" }, row.unit), ...["mean", "sd", "p5", "median", "p95"].map((q) => h("td", { class: "r num" }, fmt(row[q], d)))));
  }
  right.append(panel("Every flight, summarized", h("table", { class: "data" }, h("thead", null, h("tr", null, h("th", null, "Metric"), h("th", null, "Unit"), ...["Mean", "1σ", "5%", "Median", "95%"].map((x) => h("th", { class: "r" }, x)))), tb),
    h("p", { class: "note" }, "Units follow your goals where a goal sets one.")));
}

function histo(values, bins = 30) {
  const v = values.filter(Number.isFinite);
  if (!v.length) return null;
  const lo = Math.min(...v), hi = Math.max(...v);
  if (hi - lo < 1e-9) return { edges: [lo - 0.5, lo + 0.5], counts: [v.length] };
  const counts = new Array(bins).fill(0);
  for (const x of v) counts[Math.min(bins - 1, Math.floor(((x - lo) / (hi - lo)) * bins))]++;
  return { edges: Array.from({ length: bins + 1 }, (_, i) => lo + ((hi - lo) * i) / bins), counts };
}

function histogram(hg, label, mark) {
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag, a) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
  const W = 600, H = 150, pl = 8, pr = 8, pt = 8, pb = 22;
  const svg = el("svg", { class: "hist", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Histogram" });
  if (!hg) return svg;
  const n = hg.counts.length, max = Math.max(...hg.counts), bw = (W - pl - pr) / n;
  const x0 = hg.edges[0], x1 = hg.edges[n];
  const X = (x) => pl + ((x - x0) / (x1 - x0)) * (W - pl - pr);
  hg.counts.forEach((c, i) => {
    if (!c) return;
    const hh = ((H - pt - pb) * c) / max;
    const r = el("rect", { x: pl + i * bw + 1, y: H - pb - hh, width: Math.max(1, bw - 2), height: hh, rx: 1.5 });
    const t = el("title", {}); t.textContent = `${label(hg.edges[i])} to ${label(hg.edges[i + 1])}: ${c} flights`; r.append(t);
    svg.append(r);
  });
  svg.append(el("line", { class: "axis", x1: pl, x2: W - pr, y1: H - pb, y2: H - pb }));
  for (const [x, anchor] of [[x0, "start"], [x1, "end"]]) { const t = el("text", { x: X(x), y: H - 6, "text-anchor": anchor }); t.textContent = label(x); svg.append(t); }
  if (Number.isFinite(mark)) {
    svg.append(el("line", { class: "mark", x1: X(mark), x2: X(mark), y1: pt, y2: H - pb }));
    const t = el("text", { x: X(mark), y: H - 6, "text-anchor": "middle" }); t.textContent = "avg " + label(mark); svg.append(t);
  }
  return svg;
}

function replay() {
  const R = C.result;
  if (!R || !ui.animBox?.isConnected) return;
  const i = R.summary.notable[C.replay || "best"];
  if (i == null) return;
  const p = R.params[i];
  let out;
  try { out = flyOne(R.prep, R.study, p, { trace: true }); } catch (e) { toast(e.message, "fault"); return; }
  const tr = out.trace, s = scoreOf(R, i);
  ui.replayNote.textContent = `flight ${i + 1}: apogee ${D.fmtAlt(out.metrics.apogee)} ${D.altUnit}, wind ${show(p.windSpeed, "wind")} ${unitOf("wind")}` + (s != null && R.study.goals?.length ? `, score ${fmt(s, 1)}` : "") + (R.summary.ok[i] ? "" : ", failed") + (p.brakeFault ? ", airbrake fault" : "");
  if (!ui.anim) ui.anim = new FlightAnimation(ui.animBox, { units: D, name: R.rocket.name });
  const events = out.events.filter((e) => ["deploy", "burnout", "ignition", "apogee", "separation"].includes(e.type) && e.t >= 0).map((e) => ({ t: e.t, label: e.label || e.type, kind: e.type === "deploy" ? "good" : "" }));
  ui.anim.setData({ t: tr.t, h: tr.h, v: tr.v, east: tr.x, north: tr.y, phases: phasesFromSamples(tr.t, tr.phase), events, geo: R.study.site.lat != null ? { lat: R.study.site.lat, lon: R.study.site.lon } : null });
}
const scoreOf = (R, i) => (Number.isFinite(R.summary.totals[i]) ? R.summary.totals[i] : null);
function stopAnim() { if (ui.anim) { ui.anim.destroy(); ui.anim = null; } for (const c of ui.charts || []) c.destroy(); ui.charts = []; }

async function saveFlightsCSV() {
  const R = C.result;
  const pk = Object.keys(VARIATION), mk = Object.keys(METRICS);
  const lines = [["flight", "score", "passed", ...pk, "brakeFault", ...mk.map((k) => `${k} (${DEFAULT_UNIT[METRICS[k][0]]})`)].join(",")];
  R.metrics.forEach((m, i) => {
    const p = R.params[i];
    lines.push([i + 1, Number.isFinite(R.summary.totals[i]) ? R.summary.totals[i].toFixed(3) : "", R.summary.ok[i] ? 1 : 0, ...pk.map((k) => +(+p[k]).toPrecision(6)), p.brakeFault || 0,
      ...mk.map((k) => { const v = m[k] / DIMS[METRICS[k][0]][DEFAULT_UNIT[METRICS[k][0]]]; return Number.isFinite(v) ? +v.toPrecision(6) : ""; })].join(","));
  });
  const name = `${safeName(C.study.name) || "Study"} ${stamp()}.csv`;
  try { const r = await host.write("crow", "Runs/" + name, lines.join("\n") + "\n", true); toast(`Saved ${r.path} in Documents/Aviary/Crow Studies.`, "go"); }
  catch (e) { download(name, lines.join("\n"), "text/csv"); toast("Couldn't save to the Crow folder (" + e.message + "); downloaded it instead.", "caution"); }
}

// ------------------------------------------------------------------ Iteration tab
function stopIteration() { if (C.opt) { C.opt.stop = true; } }

function tabIterate() {
  const s = C.study, r = rocket(), o = s.optimize;
  const fits = fittingMotors(r);
  const cands = candidates(r, fits);
  const sel = new Map((o.vary || []).map((v) => [v.id, v]));
  const running = !!C.opt?.running;
  const tb = h("tbody");
  for (const c of cands) {
    const on = sel.has(c.id), saved = sel.get(c.id);
    const kind = c.dim === "length" ? "len" : c.dim === "mass" ? "mass" : c.dim === "area" ? "area" : null;
    const [u, f] = kind ? UNIT[kind]() : ["", 1];
    const rng = saved?.range || c.range;
    const rangeCell = c.choices
      ? h("td", { colspan: 2, class: "note" }, (c.labels ? `${c.choices.length} motors that fit` : c.choices.map(String).join(", ")))
      : [h("td", null, h("input", { type: "number", step: "any", value: kind ? inUnit(rng[0], kind) : tidy(rng[0]), disabled: running, onchange: (e) => setRange(c, 0, Number(e.target.value) * f) }), " ", u),
        h("td", null, h("input", { type: "number", step: "any", value: kind ? inUnit(rng[1], kind) : tidy(rng[1]), disabled: running, onchange: (e) => setRange(c, 1, Number(e.target.value) * f) }), " ", u)];
    tb.append(h("tr", { class: on ? "" : "off" },
      h("td", null, h("input", { type: "checkbox", checked: on, disabled: running, onchange: (e) => { if (e.target.checked) o.vary.push({ id: c.id }); else o.vary = o.vary.filter((v) => v.id !== c.id); studyChanged(false); tb.children[cands.indexOf(c)].classList.toggle("off", !e.target.checked); if (ui.startBtn) ui.startBtn.disabled = !o.vary.length || !(s.goals || []).length; } })),
      h("td", null, c.label[0].toUpperCase() + c.label.slice(1)),
      h("td", { class: "muted num" }, c.choices ? (c.labels ? (c.current == null ? "profile's motor" : c.labels[c.current]) : String(c.current)) : `${fmt(c.current / f, kind === "len" ? 2 : 1)} ${u}`),
      rangeCell));
  }
  const setRange = (c, j, v) => { if (!Number.isFinite(v)) return; let e = o.vary.find((x) => x.id === c.id); if (!e) { e = { id: c.id }; o.vary.push(e); } e.range = (e.range || c.range).slice(); e.range[j] = v; studyChanged(false); };
  const varyP = panelX("What Crow may change", h("span", { class: "note" }, `${o.vary.length} picked`),
    cands.length ? h("div", { style: { overflowX: "auto" } }, h("table", { class: "data tight vary-table" }, h("thead", null, h("tr", null, h("th", null, ""), h("th", null, "Variable"), h("th", null, "Now"), h("th", null, "From"), h("th", null, "To"))), tb))
      : h("p", { class: "note" }, "Give the rocket a shape (Rocket tab) for fins, nose and ballast to vary. Recovery and motors can vary without one."),
    !hasShape(r) ? h("p", { class: "note" }, "Without a shape only recovery, airbrake area and motors can vary.") : null,
    fits.length <= 1 ? h("p", { class: "note" }, "To let Crow pick a motor, add .eng files that fit the mount (same diameter) to your Motors folder.") : null);
  const limP = panel("Rules for every design",
    h("div", { class: "grid-form" },
      selectField("Fin material", o.finMaterial || "fiberglass", Object.keys(FIN_MATERIALS), (v) => { o.finMaterial = v; studyChanged(false); }, { title: "Bigger fins weigh more, at this density." }),
      qf("Heaviest at liftoff", o.limits.maxLiftoffMass, "big", (v) => { o.limits.maxLiftoffMass = v || null; studyChanged(false); }, { title: "Empty for no limit. ARC: 650 g." }),
      numField("Least stability", o.limits.minStability ?? 1.5, "cal", (v) => { o.limits.minStability = v ?? 0; studyChanged(false); }, { step: 0.1 }),
      numField("Flights per design", o.flights, "", (v) => { o.flights = Math.max(20, Math.round(v || 200)); studyChanged(false); }, { step: 50, min: 20, title: "More flights compare designs more fairly but take longer." })),
    h("p", { class: "note" }, "Each design is flown on the same flight days, so changes are compared fairly. Unsafe flights and missed musts count as a heavy penalty, so Crow never trades safety for score."));

  ui.optChartBox = h("div", { class: "opt-chart" });
  ui.optStatus = h("span", { class: "note" });
  ui.optChanges = h("div");
  const runP = panelX("Iteration", h("span", null, ui.optStatus),
    h("div", { class: "row", style: { marginBottom: "10px" } },
      running ? h("button", { class: "btn danger", onclick: () => { C.opt.stop = true; } }, "Stop and keep the best")
        : (ui.startBtn = h("button", { class: "btn primary", disabled: !o.vary.length || !(s.goals || []).length, onclick: startIteration }, C.opt?.o?.best ? "Start over" : "Start")),
      !(s.goals || []).length ? h("span", { class: "note" }, "Add goals first: Crow improves the design against them.") : !o.vary.length ? h("span", { class: "note" }, "Pick at least one thing to change.") : h("span", { class: "note" }, "Runs until you stop it. Each try changes one or a few of the picked variables a little.")),
    ui.optChartBox, ui.optChanges);
  ui.body.append(h("div", { class: "cols" }, h("div", null, runP), h("div", null, varyP, limP)));
  requestAnimationFrame(() => { drawOptChart(); drawOptChanges(); });
}

async function startIteration() {
  const s = C.study, r = rocket(), o = s.optimize;
  const fits = fittingMotors(r);
  const cands = candidates(r, fits);
  const vary = o.vary.map((v) => { const c = cands.find((x) => x.id === v.id); return c && { ...c, range: v.range || c.range }; }).filter(Boolean);
  if (!vary.length) return;
  if (C.running) { toast("Wait for the run to finish first: both use the same flight workers.", "caution"); return; }
  for (const g of s.goals || []) { const e = checkGoal(g); if (e.length) { toast(`Goal "${describeGoal(g)}": ${e.join("; ")}`, "fault"); return; } }
  pool ||= new FlightPool(set.workers > 0 ? set.workers : undefined);
  pool.cancelled = false;
  const evaluate = async (rk, st) => (await pool.run(rk, st, st.optimize?.flights || 200)).metrics;
  const opt = new Optimizer({ rocket: r, study: { ...s, flights: o.flights }, vary, motors: fits, evaluate, seed: s.seed || 7 });
  C.opt = { o: opt, running: true, stop: false, verify: null, rocketId: r.id, studyName: s.name };
  renderTab();
  try {
    ui.optStatus.textContent = "Flying the starting design…";
    await opt.start();
    let last = 0;
    while (!C.opt.stop) {
      await opt.step();
      if (performance.now() - last > 400) { last = performance.now(); drawOptChart(); }
    }
  } catch (e) { toast(e.message, "fault", 8000); }
  C.opt.running = false;
  if (set.tab === "iterate") renderTab();
}

function drawOptChart() {
  const O = C.opt;
  if (!ui.optChartBox?.isConnected) return;
  if (!O?.o?.log?.length) { if (ui.optStatus) ui.optStatus.textContent = O?.running ? "Flying the starting design…" : ""; return; }
  const log = O.o.log;
  if (!ui.optChart || ui.optChart.el !== ui.optChartBox) {
    ui.optChart = new TimeChart(ui.optChartBox, { xLabel: "Design tried", xUnit: "", yLabel: "Average score", legend: true, ariaLabel: "Score of each design tried" });
    ui.optChart.addSeries({ id: "tried", label: "Tried", color: "--faint", style: "points", digits: 1 });
    ui.optChart.addSeries({ id: "best", label: "Best so far", color: "--orange", style: "step", width: 2.25, digits: 1 });
    ui.charts.push(ui.optChart);
  }
  const tried = log.filter((x) => x.score != null && x.score < 3 * log[0].best + 1);
  ui.optChart.setData("tried", tried.map((x) => x.i), tried.map((x) => x.score));
  ui.optChart.setData("best", log.map((x) => x.i), log.map((x) => x.best));
  const b = O.o.best, base = O.o.base;
  ui.optStatus.textContent = `${O.o.iteration} designs, ${fmt(O.o.flown, 0)} flights · best ${fmt(b.score, 2)} (start ${fmt(base.score, 2)}, ${fmt(base.score > 0 ? 100 * (1 - b.score / base.score) : 0, 0)}% lower)` + (O.running ? "" : " · stopped");
}

function drawOptChanges() {
  const O = C.opt;
  if (!ui.optChanges?.isConnected) return;
  clear(ui.optChanges);
  if (!O?.o?.best || O.running) return;
  const ch = O.o.changes();
  const kindOf = (dim) => (dim === "length" ? "len" : dim === "mass" ? "mass" : dim === "area" ? "area" : null);
  const val = (c, x) => { const k = kindOf(c.dim); return typeof x === "number" && k ? `${fmt(x / UNIT[k]()[1], k === "len" ? 2 : 1)} ${unitOf(k)}` : String(x); };
  ui.optChanges.append(h("div", { class: "sub-title" }, ch.length ? "Best design: what changed" : "No change beat the starting design yet."));
  if (ch.length) ui.optChanges.append(h("table", { class: "data changes" }, h("thead", null, h("tr", null, h("th", null, "Variable"), h("th", null, "Was"), h("th", null, "Now"))),
    h("tbody", null, ch.map((c) => h("tr", null, h("td", null, c.label[0].toUpperCase() + c.label.slice(1)), h("td", null, val(c, c.from)), h("td", { class: "to" }, val(c, c.to)))))));
  const vBox = h("span", { class: "note" }, O.verify ? `On ${O.verify.flights} fresh flight days: start ${fmt(O.verify.start, 2)}, best ${fmt(O.verify.best, 2)} (${fmt(O.verify.improvementPct, 0)}% lower).` : "");
  ui.optChanges.append(h("div", { class: "row", style: { marginTop: "10px", flexWrap: "wrap" } },
    ch.length ? h("button", { class: "btn", onclick: async (e) => { e.target.disabled = true; vBox.textContent = "Flying both on fresh flight days…"; try { O.verify = await O.o.verify(); } catch (x) { toast(x.message, "fault"); } drawOptChanges(); } }, "Check on fresh flight days") : null,
    ch.length ? h("button", { class: "btn primary", onclick: saveBest }, "Save as a new rocket") : null, vBox));
}

async function saveBest() {
  const O = C.opt;
  const r = structuredClone(O.o.best.rocket);
  const src = C.store.rockets.find((x) => x.id === O.rocketId);
  r.id = uid(); r.name = `${(src?.name || r.name).replace(/^Example:\s*/, "")} (Crow ${new Date().toLocaleDateString()})`;
  r.notes = ((r.notes || "") + `\nImproved by Crow's iteration mode for "${O.studyName}": ` + O.o.changes().map((c) => `${c.label} ${c.from} → ${c.to}`).join("; ")).trim();
  C.store.rockets.push(r);
  await saveRockets(host, C.store);
  if (await confirmBox("Saved", `"${r.name}" is now in the shared rocket list (Mockingbird and Heron see it too). Switch this study to it?`, "Switch")) {
    C.study.rocketId = r.id; C.result = null; C.opt = null; studyChanged(true);
  } else render();
}

main().catch((e) => { document.body.textContent = "Crow couldn't start: " + e.message; });
