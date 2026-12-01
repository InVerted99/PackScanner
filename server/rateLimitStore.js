'use strict';
// express-rate-limit store that keeps counts in Postgres. On Vercel every function instance has its
// own memory, so in-memory counts would let a client multiply its limit by the number of instances.
// If the database can't be reached the request fails (closed), like Flashtastic's limiter.
const { q } = require('./db');

class PgStore {
  constructor(name) { this.prefix = name + ':'; }
  init(options) { this.windowMs = options.windowMs; }
  async increment(key) {
    const now = Date.now();
    if (Math.random() < 0.01) q.rateLimitPurge(now).catch(() => {}); // drop ended windows now and then
    const r = await q.rateLimitHit((this.prefix + key).slice(0, 200), now, this.windowMs);
    return { totalHits: Number(r.hits), resetTime: new Date(Number(r.reset_at)) };
  }
  async decrement(key) { await q.rateLimitUndo((this.prefix + key).slice(0, 200)); }
  async resetKey(key) { await q.rateLimitReset((this.prefix + key).slice(0, 200)); }
}

module.exports = { PgStore };
