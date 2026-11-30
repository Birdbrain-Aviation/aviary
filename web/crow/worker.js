// Flies a range of a study's flights off the page's thread. Messages:
//   { id, rocket, study, from, to }  ->  { id, params, metrics }
import { flyRange } from "./engine/runs.js";
import { prepare } from "./engine/flight.js";

let cacheKey = null, cachePrep = null;
self.onmessage = (e) => {
  const { id, rocket, study, from, to } = e.data;
  try {
    // the same rocket and site come many times in a row: build its aerodynamics once
    const key = JSON.stringify(rocket) + JSON.stringify(study.site);
    if (key !== cacheKey) { cacheKey = key; cachePrep = prepare(rocket, study); }
    const out = flyRange(rocket, study, from, to, cachePrep);
    self.postMessage({ id, params: out.params, metrics: out.metrics });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
