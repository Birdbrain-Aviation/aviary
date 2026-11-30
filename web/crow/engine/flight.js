// One Crow flight on Aviary's simulator, with a modelled flight computer
// doing the flight computer's jobs (deployments, staging, airbrakes) from
// noisy, lagged readings, as a real one would.
//
// The flight computer as a 1-10 accuracy rating: 10 is a tuned,
// well-characterized system, 1 a rough, untuned one. Each quantity blends
// geometrically from its best value (10) to its worst (1).
import { FlightSim, rng, prepareRocket } from "../../shared/js/sim.js";
import { siteAtmosphere, G } from "../../shared/js/atmosphere.js";
import { aeroModel, hasShape, interp, stability } from "../../shared/js/aero.js";
import { applyParams } from "./study.js";

const geo = (best, worst, s) => best * Math.pow(worst / best, s);

export function flightComputer(accuracy = 8) {
  const s = (10 - Math.min(10, Math.max(1, accuracy))) / 9;
  return {
    accuracy,
    altitudeNoise: geo(0.3, 4, s),     // m, 1 sigma per reading
    altitudeBias: geo(0.3, 8, s),      // m, 1 sigma, fixed for a flight
    speedNoise: geo(0.2, 4, s),        // m/s, 1 sigma per estimate
    lag: geo(0.02, 0.4, s),            // s, filter delay
    rate: geo(100, 10, s),             // Hz
    modelError: geo(0.02, 0.25, s),    // 1 sigma, fractional error in the drag it assumes
    servoDelay: geo(0.02, 0.12, s),    // s
    tiltNoise: geo(0.5, 5, s),         // degrees, on its tilt reading (for staging lockouts)
  };
}

// Apogee of a vertical coast with quadratic drag (closed form).
export function predictApogee(h, v, mass, rho, cdA) {
  const k = 0.5 * rho * cdA;
  if (k <= 0) return h + (Math.max(v, 0) ** 2) / (2 * G);
  return h + (mass / (2 * k)) * Math.log1p((k * Math.max(v, 0) ** 2) / (mass * G));
}

// What Crow needs to know about a rocket once, for every flight of a run.
export function prepare(rocket, study) {
  const r = prepareRocket(rocket);
  const shape = hasShape(r);
  const aero = shape ? aeroModel(r, study.site) : null;
  const top = r.stages.length - 1;
  return {
    rocket, shape, aero,
    stability: shape ? stability(r) : null,
    // the flight computer's idea of the rocket: its coast mass and body drag
    coastMass: r.stages.reduce((m, s) => m + s.dryMass + (s.motorObj ? (s.motorCount || 1) * (s.motorObj.totalMass - s.motorObj.propMass) : 0), 0),
    topCoastMass: r.stages[top].dryMass + (r.stages[top].motorObj ? (r.stages[top].motorCount || 1) * (r.stages[top].motorObj.totalMass - r.stages[top].motorObj.propMass) : 0),
    liftoffMass: r.stages.reduce((m, s) => m + s.dryMass + (s.motorObj ? (s.motorCount || 1) * s.motorObj.totalMass : 0), 0),
  };
}

// Past apogee, deployments settled: the descent can take coarser steps.
const t0Settled = (sim, called) => sim.t > called + 4 && sim.t - sim.lastDeploy > 3;

// Fly one flight. Returns its metrics (SI) and, with trace: true, samples to draw it.
export function flyOne(prep, study, p, { trace = false, maxTime = 1500 } = {}) {
  const { rocket, site, opts } = applyParams(prep.rocket, study, p);
  const sim = new FlightSim(rocket, site, { mode: "external", dt: 0.004, descentDt: 0.05, aero: prep.aero, seed: p.fcSeed, ...opts });
  const fc = flightComputer(study.flightComputer?.accuracy ?? 8);
  const R = rng(p.fcSeed || 1);
  const atm = siteAtmosphere(study.site);
  const S = sim.r.stages, top = S.length - 1;
  const ab = sim.r.airbrakes, brakeTarget = study.airbrakes?.target || 0;
  const useBrakes = ab.enabled && brakeTarget > 0;
  const lockout = study.airbrakes?.lockout ?? 0.2;
  const bias = R.gauss() * fc.altitudeBias;
  const bodyErr = Math.max(0.3, 1 + R.gauss() * fc.modelError), flapErr = Math.max(0.3, 1 + R.gauss() * fc.modelError);
  const margin = 1 + 2 * fc.altitudeNoise;
  let estZ = 0, estV = 0, peak = 0, apogeeCalled = null, nextFc = 0, cmd = 0, servo = 0, maxBrake = 0, maxSpeed = 0, lockedOut = new Set();
  const fired = new Set();
  const out = trace ? { t: [], h: [], v: [], x: [], y: [], phase: [], tilt: [], brake: [], fcAlt: [] } : null;
  let nextRec = 0;

  // the flight computer's model of body drag (nominal rocket, its own error)
  const bodyCdA = (mach) => {
    const b = sim.bottom;
    if (prep.aero) { const st = prep.aero.stacks[b]; return interp(mach, st.cd.mach, st.cd.off) * (prep.rocket.stages[b].cd / interp(0.3, st.cd.mach, st.cd.off)) * st.A * bodyErr; }
    let D = 0;
    for (let k = b; k < S.length; k++) D = Math.max(D, S[k].diameter);
    return (prep.rocket.stages[b].cd || 0.5) * Math.PI * D * D / 4 * bodyErr;
  };

  sim.launch();
  let step = 0.01;
  while (!sim.done && sim.t < maxTime) {
    // fine steps on the way up; once past apogee with nothing left to do quickly, coarser ones
    step = sim.apogee && apogeeCalled !== null && t0Settled(sim, apogeeCalled) ? 0.05 : 0.01;
    sim.step(step);
    const t = sim.t;
    const speed = Math.hypot(sim.vx, sim.vy, sim.v);
    if (speed > maxSpeed && !sim.apogee) maxSpeed = speed;
    if (sim.liftoff === null && sim.burnout[0] !== null && t > sim.burnout[0] + 1) break;   // never left the pad

    // ---- flight computer: samples at its own rate, through its filter
    if (t >= nextFc - 1e-9) {
      const dtf = 1 / fc.rate;
      nextFc = t + dtf;
      const a = fc.lag > 0 ? 1 - Math.exp(-dtf / fc.lag) : 1;
      estZ += a * (sim.h + bias + R.gauss() * fc.altitudeNoise - estZ);
      estV += a * (sim.v + R.gauss() * fc.speedNoise - estV);
      if (estZ > peak) peak = estZ;
      const lastBurn = sim.burnout[top];
      const allBurnt = lastBurn !== null || (S[top].ignition === "never");
      if (apogeeCalled === null && sim.liftoff !== null && allBurnt && estZ < peak - margin && estV < 2) apogeeCalled = t;

      // staging: light a commanded upper stage after the stage below burns out,
      // unless the rocket is tilted past the stage's lockout
      for (let k = 1; k <= top; k++) {
        if (S[k].ignition !== "commanded" || sim.ign[k] !== null || lockedOut.has(k) || sim.burnout[k - 1] === null) continue;
        if (t < sim.burnout[k - 1] + (S[k].ignitionDelay || 0) + fc.lag) continue;
        const tilt = sim.tilt * 57.29578 + R.gauss() * fc.tiltNoise;
        if (S[k].maxTilt > 0 && tilt > S[k].maxTilt) { lockedOut.add(k); continue; }
        sim.command({ type: "ignite", stage: k, source: "flight computer" });
      }
      // deployments the flight computer makes
      for (const d of sim.r.recovery) {
        if (fired.has(d.id) || sim.deployed[d.id] !== undefined) continue;
        let go = false;
        if (d.deploy === "apogee") go = apogeeCalled !== null && t >= apogeeCalled + (d.delay || 0);
        else if (d.deploy === "altitude") go = apogeeCalled !== null && estZ <= d.altitude;
        else if (d.deploy === "timer") go = sim.liftoff !== null && t >= sim.liftoff + (d.time || 0);
        if (go) { fired.add(d.id); sim.command({ type: "deploy", id: d.id, source: "flight computer" }); }
      }
      // airbrakes: put the predicted apogee on the target
      if (useBrakes) {
        const after = lastBurn !== null && t > lastBurn + lockout;
        if (after && apogeeCalled === null) {
          const rho = atm.density(Math.max(0, estZ));
          const mach = Math.abs(estV) / atm.soundSpeed(Math.max(0, estZ));
          const body = bodyCdA(mach), flap = (prep.rocket.airbrakes?.cd ?? 1.2) * ab.area * flapErr;
          const mass = top > 0 && sim.bottom === top ? prep.topCoastMass : prep.coastMass;
          if (predictApogee(estZ, estV, mass, rho, body) <= brakeTarget) cmd = 0;
          else if (predictApogee(estZ, estV, mass, rho, body + flap) >= brakeTarget) cmd = 1;
          else {
            let lo = 0, hi = 1;
            for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (predictApogee(estZ, estV, mass, rho, body + mid * flap) > brakeTarget) lo = mid; else hi = mid; }
            cmd = (lo + hi) / 2;
          }
        } else cmd = 0;
      }
    }
    if (useBrakes) {
      servo += (cmd - servo) * Math.min(1, step / Math.max(fc.servoDelay, 1e-3));
      let want = servo;
      const lastBurn = sim.burnout[top];
      if (p.brakeFault === 1) want = 0;
      else if (p.brakeFault === 2 && lastBurn !== null && t > lastBurn + lockout) want = 1;
      else if (p.brakeFault === 3 && lastBurn !== null && t > lastBurn + lockout + p.freezeAfter) sim.brakeHeld = true;
      sim.actuate(ab.name, want);
      if (sim.brake > maxBrake) maxBrake = sim.brake;
    }
    if (out && t >= nextRec - 1e-9) {
      nextRec = t + (sim.apogee ? 0.2 : 0.02);
      out.t.push(+(t - (sim.liftoff ?? 0)).toFixed(3)); out.h.push(sim.h); out.v.push(sim.v); out.x.push(sim.x); out.y.push(sim.y);
      out.phase.push(sim.phase); out.tilt.push(sim.tilt * 57.29578); out.brake.push(sim.brake); out.fcAlt.push(estZ);
    }
  }
  const dep = sim.events.filter((e) => e.type === "deploy");
  const st = prep.stability;
  const metrics = {
    apogee: sim.maxH,
    apogeeTime: sim.apogee ? sim.apogee.t - (sim.liftoff ?? 0) : NaN,
    flightTime: sim.landed ? sim.landed.t - (sim.liftoff ?? 0) : NaN,
    landingSpeed: sim.landed ? Math.abs(sim.events.find((e) => e.type === "landing")?.impact ?? 0) : NaN,
    drift: Math.hypot(sim.x, sim.y),
    railExitSpeed: sim.railExit ? sim.railExit.v : NaN,
    peakAcceleration: sim.maxA,
    maxSpeed,
    maxMach: sim.maxMach,
    airbrakeTravel: 100 * maxBrake,
    liftoffMass: prep.liftoffMass * p.dryMass + (prep.liftoffMass - prep.rocket.stages.reduce((m, s) => m + s.dryMass, 0)) * (1 - p.dryMass),
    stabilityMargin: st ? Math.min(st.marginLiftoff, st.marginBurnout) : prep.rocket.stability ?? NaN,
    openingLoad: dep.length ? sim.openingLoad : NaN,
    deployAfterApogee: dep.length && sim.apogee ? dep[0].t - sim.apogee.t : NaN,
    maxAoa: sim.maxAoa * 57.29578,
    brakeFault: p.brakeFault || 0,
    stagesLockedOut: lockedOut.size,
  };
  if (sim.liftoff === null) { metrics.flightTime = 0; metrics.landingSpeed = 0; metrics.drift = 0; }
  return trace ? { metrics, trace: out, events: sim.events.map((e) => ({ ...e, t: e.t - (sim.liftoff ?? 0) })) } : { metrics };
}
