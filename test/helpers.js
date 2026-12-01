'use strict';
// Starts the app on a random port with a throwaway data folder, and gives a tiny cookie-aware client.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'packscanner-test-'));

function startServer({ registration, dir = tempDir() } = {}) {
  if (registration) process.env.REGISTRATION = registration; else delete process.env.REGISTRATION;
  process.env.DATA_DIR = dir;
  process.env.NODE_ENV = 'test';
  const app = require('../server/server');
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        base, dir,
        close: () => new Promise(r => server.close(async () => {
          await require('../server/db').close();
          // Windows may hold the file briefly after closing; temp folders are cleaned up best-effort
          setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} r(); }, 100);
        })),
      });
    });
  });
}

function client(base) {
  const c = {
    cookie: null,
    csrf: null,
    async req(method, url, { body, raw, headers = {}, origin = base, csrf = true, cookie } = {}) {
      const h = { ...headers };
      if (origin) h.Origin = origin;
      const ck = cookie !== undefined ? cookie : c.cookie;
      if (ck) h.Cookie = ck;
      if (csrf && c.csrf && method !== 'GET') h['X-CSRF-Token'] = c.csrf;
      let payload;
      if (raw !== undefined) payload = raw;
      else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = h['Content-Type'] || 'application/json'; }
      const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) {
        const m = setCookie.match(/^([^=]+)=([^;]*)/);
        if (m) c.cookie = m[2] ? `${m[1]}=${m[2]}` : null;
      }
      let data = null;
      const text = await res.text();
      try { data = JSON.parse(text); } catch { data = text; }
      if (data && data.csrfToken) c.csrf = data.csrfToken;
      return { status: res.status, data, headers: res.headers, setCookie };
    },
  };
  return c;
}

module.exports = { startServer, client, tempDir };
