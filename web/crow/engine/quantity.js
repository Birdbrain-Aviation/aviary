// Quantities with units for Crow's goals, variation and imports: "800 ft",
// "37 s", "20 ft/s", "650 g", "1.5 cal". Values inside Crow are SI.
import { G0, FT } from "../../shared/js/units.js";

export const DIMS = {
  length: { m: 1, mm: 1e-3, cm: 0.01, km: 1000, ft: FT, in: 0.0254, mi: 1609.344 },
  time: { s: 1, ms: 1e-3, min: 60 },
  speed: { "m/s": 1, "ft/s": FT, mph: 0.44704, "km/h": 1 / 3.6, kn: 0.514444 },
  acceleration: { G: G0, "m/s2": 1, "ft/s2": FT },
  mass: { kg: 1, g: 1e-3, lb: 0.45359237, oz: 0.028349523125 },
  area: { m2: 1, cm2: 1e-4, mm2: 1e-6, in2: 0.00064516, ft2: 0.09290304 },
  angle: { deg: 1, rad: 180 / Math.PI },
  number: { "": 1 },
  calibers: { cal: 1 },
  percent: { "%": 1 },
};
const ALIASES = { meter: "m", meters: "m", metre: "m", metres: "m", feet: "ft", foot: "ft", "'": "ft", inch: "in", inches: "in", '"': "in",
  sec: "s", secs: "s", second: "s", seconds: "s", minute: "min", minutes: "min", fps: "ft/s", "ft/sec": "ft/s", kph: "km/h", knots: "kn",
  gs: "G", gees: "G", g_load: "G", "m/s^2": "m/s2", "m/s²": "m/s2", "ft/s^2": "ft/s2", "ft/s²": "ft/s2",
  gram: "g", grams: "g", lbs: "lb", pound: "lb", pounds: "lb", ounce: "oz", ounces: "oz",
  "m²": "m2", "cm²": "cm2", "mm²": "mm2", "in²": "in2", "ft²": "ft2", degree: "deg", degrees: "deg", "°": "deg",
  caliber: "cal", calibers: "cal", calibres: "cal", pct: "%", percent: "%" };

export const DEFAULT_UNIT = { length: "m", time: "s", speed: "m/s", acceleration: "G", mass: "kg", area: "m2", angle: "deg", number: "", calibers: "cal", percent: "%" };

export function unitKey(dim, unit) {
  const t = DIMS[dim];
  if (!t) return null;
  if (unit in t) return unit;
  const a = ALIASES[unit] ?? ALIASES[String(unit).toLowerCase()];
  if (a && a in t) return a;
  const low = String(unit).toLowerCase();
  for (const k of Object.keys(t)) if (k.toLowerCase() === low && !(dim === "acceleration" && low === "g")) return k;
  return null;
}

// "800 ft" -> { si: 243.84, unit: "ft", value: 800 }. A bare number is in the default unit.
export function parseQuantity(text, dim) {
  if (typeof text === "number") return { si: text * DIMS[dim][DEFAULT_UNIT[dim]], unit: DEFAULT_UNIT[dim], value: text };
  const m = String(text).trim().match(/^([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*(.*)$/i);
  if (!m) throw new Error(`"${text}" isn't a number with a unit`);
  const value = Number(m[1]);
  const raw = m[2].trim() || DEFAULT_UNIT[dim];
  const unit = unitKey(dim, raw);
  if (unit === null) throw new Error(`"${raw}" isn't a unit of ${dim} (use ${Object.keys(DIMS[dim]).filter(Boolean).join(", ")})`);
  return { si: value * DIMS[dim][unit], unit, value };
}

export const toUnit = (si, dim, unit) => si / DIMS[dim][unit];
export const fromUnit = (v, dim, unit) => v * DIMS[dim][unit];
