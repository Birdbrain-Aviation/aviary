// A few Web Workers flying flights in parallel, so long runs don't freeze the
// window. run() splits the flights into chunks and returns them in order.
export class FlightPool {
  constructor(n = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1))) {
    this.workers = Array.from({ length: n }, () => new Worker(new URL("./worker.js", import.meta.url), { type: "module" }));
    this.next = 1;
    this.pending = new Map();
    for (const w of this.workers) w.onmessage = (e) => { const p = this.pending.get(e.data.id); if (p) { this.pending.delete(e.data.id); e.data.error ? p.reject(new Error(e.data.error)) : p.resolve(e.data); } };
    this.cancelled = false;
  }
  get size() { return this.workers.length; }

  _send(w, msg) { return new Promise((resolve, reject) => { const id = this.next++; this.pending.set(id, { resolve, reject }); w.postMessage({ ...msg, id }); }); }

  // Fly flights [0, count) of the study. onProgress(done, count).
  async run(rocket, study, count, onProgress) {
    const r = structuredClone(rocket), s = structuredClone(study);
    const chunk = Math.max(4, Math.min(50, Math.ceil(count / (this.size * 4))));
    const jobs = [];
    for (let a = 0; a < count; a += chunk) jobs.push([a, Math.min(count, a + chunk)]);
    const params = new Array(count), metrics = new Array(count);
    let done = 0, j = 0;
    const lane = async (w) => {
      while (j < jobs.length) {
        if (this.cancelled) throw new Error("cancelled");
        const [a, b] = jobs[j++];
        const out = await this._send(w, { rocket: r, study: s, from: a, to: b });
        for (let i = a; i < b; i++) { params[i] = out.params[i - a]; metrics[i] = out.metrics[i - a]; }
        done += b - a;
        onProgress && onProgress(done, count);
      }
    };
    await Promise.all(this.workers.map(lane));
    return { params, metrics };
  }
  terminate() { for (const w of this.workers) w.terminate(); }
}
