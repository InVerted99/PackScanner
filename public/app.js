(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  /* ================= server API ================= */
  class ApiError extends Error {
    constructor(message, status, fields) { super(message); this.status = status; this.fields = fields || {}; }
  }
  let sb = null; // Supabase client (shared Flashtastic accounts), created at start-up from /api/config
  const api = {
    async call(method, url, body) {
      const opts = { method, credentials: 'same-origin', cache: 'no-store', headers: {} };
      if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
      // The Supabase access token says who is signed in (supabase-js refreshes it automatically).
      const session = sb && (await sb.auth.getSession()).data.session;
      if (session) opts.headers.Authorization = 'Bearer ' + session.access_token;
      let res;
      try { res = await fetch(url, opts); }
      catch { throw new ApiError('Can’t reach the server. Check your connection.', 0); }
      let data = {};
      try { data = await res.json(); } catch {}
      if (res.status === 401) { if (sb) sb.auth.signOut({ scope: 'local' }).catch(() => {}); signedOut('Your session ended. Please sign in again.'); }
      if (!res.ok) throw new ApiError(data.error || 'Something went wrong. Please try again.', res.status, data.fields);
      return data;
    },
  };

  // Codes saved on this device by the earlier, offline version of the app.
  const LEGACY_KEY = 'packscanner.codes.v1';
  function legacyCodes() {
    try { const v = JSON.parse(localStorage.getItem(LEGACY_KEY) || '[]'); return Array.isArray(v) ? v : []; }
    catch { return []; }
  }

  let codes = [];
  const clean = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // Mirrors the server rules so mistakes are caught before sending.
  const CODE_RE = /^[A-Z0-9]{4,32}$/;
  const cleanCollection = (s) => cleanNote(s).slice(0, 40).trim();
  // Collections exist while at least one code is in them, sorted by name.
  const collectionNames = () => [...new Set(codes.map(c => c.collection).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const cleanNote = (s) => String(s || '').replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);

  /* ================= tabs ================= */
  function showTab(name) {
    $$('[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
    if (name === 'scan') startCamera(true); else stopCamera();
    if (name === 'vault') renderList();
    window.scrollTo({ top: 0 });
  }
  $$('[data-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $$('[data-goto]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.goto)));

  /* ================= toast ================= */
  let toastTimer;
  function toast(msg, actionLabel, onAction) {
    const t = $('#toast');
    $('#toastText').textContent = msg;
    const a = $('#toastAction');
    a.textContent = actionLabel || '';
    a.onclick = () => { t.classList.remove('show'); onAction && onAction(); };
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), actionLabel ? 5000 : 2200);
  }

  /* ================= clipboard ================= */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch {}
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false; try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  }

  /* ================= camera ================= */
  const video = $('#video');
  let stream = null, torchOn = false, camDenied = false;

  async function startCamera(silent) {
    if (stream || !isSignedIn()) return;
    const empty = $('#camEmpty'), msg = $('#camMsg');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.isSecureContext) {
      msg.textContent = 'The live camera only works when this page is opened over https. You can still scan from a photo or type a code.';
      $('#startCam').hidden = true;
      empty.hidden = false;
      return;
    }
    if (silent && camDenied) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      });
      video.srcObject = stream;
      await video.play().catch(() => {});
      empty.hidden = true;
      $('#shutter').disabled = false;
      const track = stream.getVideoTracks()[0];
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      $('#torchBtn').hidden = !caps.torch;
      if (caps.focusMode && caps.focusMode.includes('continuous')) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      }
    } catch (e) {
      stream = null;
      camDenied = true;
      msg.textContent = e && e.name === 'NotAllowedError'
        ? 'Camera access was blocked. Allow it in your browser settings, or scan from a photo instead.'
        : 'No camera found. You can scan from a photo or type a code.';
      empty.hidden = false;
      $('#shutter').disabled = true;
    }
  }
  function stopCamera() {
    if (!stream) return;
    stream.getTracks().forEach(t => t.stop());
    stream = null; torchOn = false;
    $('#torchBtn').classList.remove('on');
    $('#shutter').disabled = true;
  }
  $('#startCam').addEventListener('click', () => { camDenied = false; startCamera(false); });
  $('#torchBtn').addEventListener('click', async () => {
    if (!stream) return;
    torchOn = !torchOn;
    try {
      await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: torchOn }] });
      $('#torchBtn').classList.toggle('on', torchOn);
    } catch { torchOn = false; }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();
    else if ($('#view-scan').classList.contains('active') && !sheetOpen()) startCamera(true);
  });

  // Grab exactly the area under the on-screen frame (video uses object-fit: cover).
  function captureFrame() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const vr = video.getBoundingClientRect(), fr = $('#frame').getBoundingClientRect();
    const scale = Math.max(vr.width / vw, vr.height / vh);
    const ox = (vr.width - vw * scale) / 2, oy = (vr.height - vh * scale) / 2;
    // add a little margin around the frame
    const padX = fr.width * 0.04, padY = fr.height * 0.15;
    let sx = (fr.left - vr.left - ox - padX) / scale, sy = (fr.top - vr.top - oy - padY) / scale;
    let sw = (fr.width + padX * 2) / scale, sh = (fr.height + padY * 2) / scale;
    sx = Math.max(0, sx); sy = Math.max(0, sy);
    sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
    const c = document.createElement('canvas');
    c.width = Math.round(sw); c.height = Math.round(sh);
    c.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c;
  }

  $('#shutter').addEventListener('click', () => {
    const c = captureFrame();
    if (!c) return toast('Camera is not ready yet');
    if (navigator.vibrate) navigator.vibrate(30);
    openSheet({ image: c.toDataURL('image/jpeg', .85) });
    recognize(c, 'line');
  });

  /* ================= OCR ================= */
  // Tesseract's legacy engine reads the faint dot-matrix print on packs far better than the default one.
  let workerPromise = null;
  function getWorker() {
    if (!workerPromise) {
      if (!window.Tesseract) return Promise.reject(new Error('OCR engine failed to load. Check your internet connection.'));
      // Engine files are served by our own server (see scripts/copy-vendor.js), never a CDN.
      workerPromise = Tesseract.createWorker('eng', 0, {
        legacyCore: true,
        legacyLang: true,
        workerBlobURL: false,
        workerPath: '/vendor/tesseract/worker.min.js',
        corePath: '/vendor/tesseract-core',
        langPath: '/vendor/lang',
      }).then(async (w) => {
        await w.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' });
        return w;
      }).catch(e => { workerPromise = null; throw e; });
    }
    return workerPromise;
  }

  // Pipeline: scale -> deslant italic print -> max(R,G,B) so red/green stripes fade ->
  // blur to merge dots into strokes -> adaptive threshold -> drop stripes, bars and specks.
  function preprocess(src, { targetH, maxW, blur = 2, shear = 0, band = false }) {
    let scale = targetH ? targetH / src.height : 1;
    if (maxW && src.width * scale > maxW) scale = maxW / src.width;
    scale = Math.min(scale, 4);
    const sw = Math.max(1, Math.round(src.width * scale)), h = Math.max(1, Math.round(src.height * scale));
    const w = Math.round(sw + shear * h);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(1, 0, shear, 1, 0, 0);
    ctx.drawImage(src, 0, 0, sw, h);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const img = ctx.getImageData(0, 0, w, h), d = img.data;
    let g = new Float32Array(w * h);
    for (let i = 0, p = 0; p < g.length; i += 4, p++) g[p] = Math.max(d[i], d[i + 1], d[i + 2]);
    if (blur > 0) g = boxBlur(g, w, h, blur);
    const local = boxBlur(g, w, h, 25);
    let bin = new Uint8Array(w * h);
    for (let p = 0; p < g.length; p++) bin[p] = g[p] < local[p] - 8 ? 1 : 0;
    bin = filterParts(bin, w, h, band);
    for (let i = 0, p = 0; p < g.length; i += 4, p++) {
      const v = bin[p] ? 0 : 255;
      d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    // white padding helps Tesseract with text near the edges
    const pad = 24, out = document.createElement('canvas');
    out.width = w + pad * 2; out.height = h + pad * 2;
    const o = out.getContext('2d');
    o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height);
    o.drawImage(c, pad, pad);
    return out;
  }
  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(src.length), out = new Float32Array(src.length), n = r * 2 + 1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let s = 0;
      for (let k = -r; k <= r; k++) s += src[row + Math.min(w - 1, Math.max(0, k))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = s / n;
        s += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = s / n;
        s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }
  // Keep only blobs that look like characters. With band=true, also keep only the densest text line.
  function filterParts(bin, w, h, band) {
    const lab = new Int32Array(w * h).fill(-1), parts = [], stack = [];
    for (let p0 = 0; p0 < bin.length; p0++) {
      if (!bin[p0] || lab[p0] >= 0) continue;
      const id = parts.length;
      let x0 = w, y0 = h, x1 = 0, y1 = 0, a = 0;
      stack.push(p0); lab[p0] = id;
      while (stack.length) {
        const p = stack.pop(), x = p % w, y = (p / w) | 0;
        a++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx;
          if (bin[q] && lab[q] < 0) { lab[q] = id; stack.push(q); }
        }
      }
      parts.push({ x0, y0, x1, y1, a, pw: x1 - x0 + 1, ph: y1 - y0 + 1 });
    }
    const keep = parts.map(c =>
      !(c.x0 === 0 || c.y0 === 0 || c.x1 === w - 1 || c.y1 === h - 1) && // touches the edge
      !(c.pw > w * 0.3 || c.ph > h * 0.7) &&                            // huge
      !(c.pw > c.ph * 3 && c.pw > h * 0.4));                             // stripe
    const hs = parts.filter((c, i) => keep[i] && c.ph > h * 0.06).map(c => c.ph).sort((a, b) => a - b);
    const charH = hs.length ? hs[(hs.length / 2) | 0] : h * 0.3;
    parts.forEach((c, i) => {
      if (!keep[i]) return;
      if (c.ph > charH * 1.8) keep[i] = false;                                           // logo bars
      else if (c.a > charH * charH * 0.9 && c.a / (c.pw * c.ph) > 0.75) keep[i] = false; // solid blocks
      else if (c.a < charH * charH * 0.004) keep[i] = false;                             // specks
    });
    if (band) {
      const prof = new Float32Array(h);
      parts.forEach((c, i) => { if (keep[i]) for (let y = c.y0; y <= c.y1; y++) prof[y] += c.a / c.ph; });
      let by = 0;
      for (let y = 0; y < h; y++) if (prof[y] > prof[by]) by = y;
      parts.forEach((c, i) => { if (keep[i] && (c.y1 < by - charH * 0.9 || c.y0 > by + charH * 0.9)) keep[i] = false; });
    }
    const out = new Uint8Array(w * h);
    for (let p = 0; p < bin.length; p++) if (lab[p] >= 0 && keep[lab[p]]) out[p] = 1;
    return out;
  }

  // Whole photo: smear ink sideways so each printed line becomes one wide blob,
  // keep blobs shaped like a code, and return their boxes in source pixels.
  function findLines(src) {
    const scale = Math.min(2, 1400 / Math.max(src.width, src.height));
    const w = Math.round(src.width * scale), h = Math.round(src.height * scale);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let g = new Float32Array(w * h);
    for (let i = 0, p = 0; p < g.length; i += 4, p++) g[p] = Math.max(d[i], d[i + 1], d[i + 2]);
    g = boxBlur(g, w, h, 1);
    const local = boxBlur(g, w, h, 12);
    const ink = new Uint8Array(w * h);
    for (let p = 0; p < g.length; p++) ink[p] = g[p] < local[p] - 10 ? 1 : 0;
    // horizontal run-length smoothing: fill short gaps between ink pixels
    const gap = Math.max(6, Math.round(w / 90));
    const smear = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      let last = -1e9;
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (!ink[p]) continue;
        if (x - last <= gap) for (let k = last + 1; k <= x; k++) smear[y * w + k] = 1;
        smear[p] = 1; last = x;
      }
    }
    // close small vertical gaps (dot rows)
    for (let x = 0; x < w; x++) {
      let last = -1e9;
      for (let y = 0; y < h; y++) {
        if (!smear[y * w + x]) continue;
        if (y - last <= 3) for (let k = last + 1; k < y; k++) smear[k * w + x] = 1;
        last = y;
      }
    }
    const lab = new Int32Array(w * h).fill(-1), boxes = [], stack = [];
    for (let p0 = 0; p0 < smear.length; p0++) {
      if (!smear[p0] || lab[p0] >= 0) continue;
      let x0 = w, y0 = h, x1 = 0, y1 = 0, a = 0;
      stack.push(p0); lab[p0] = boxes.length;
      while (stack.length) {
        const p = stack.pop(), x = p % w, y = (p / w) | 0;
        a += ink[p];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        for (const q of [p - 1, p + 1, p - w, p + w]) {
          if (q < 0 || q >= smear.length || (q % w === 0 && p % w === w - 1) || (p % w === 0 && q % w === w - 1)) continue;
          if (smear[q] && lab[q] < 0) { lab[q] = boxes.length; stack.push(q); }
        }
      }
      boxes.push({ x0, y0, x1, y1, ink: a });
    }
    const k = 1 / scale;
    const found = boxes
      .filter(b => {
        const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1, density = b.ink / (bw * bh);
        return bh >= 8 && bh <= h * 0.06 && bw >= bh * 4 && bw <= bh * 20 && bw < w * 0.9 && density > 0.08 && density < 0.6;
      })
      .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    // merge pieces of the same line (same row, close together)
    const merged = [];
    for (const b of found) {
      const bh = b.y1 - b.y0 + 1;
      const m = merged.find(o => {
        const overlapY = Math.min(o.y1, b.y1) - Math.max(o.y0, b.y0);
        return overlapY > 0.5 * Math.min(bh, o.y1 - o.y0 + 1) && b.x0 < o.x1 + bh * 3 && b.x1 > o.x0 - bh * 3;
      });
      if (m) { m.x0 = Math.min(m.x0, b.x0); m.x1 = Math.max(m.x1, b.x1); m.y0 = Math.min(m.y0, b.y0); m.y1 = Math.max(m.y1, b.y1); }
      else merged.push({ ...b });
    }
    return merged
      .map(b => {
        const bh = b.y1 - b.y0 + 1, px = bh * 3, py = bh * 1.2;
        const x = Math.max(0, (b.x0 - px) * k), y = Math.max(0, (b.y0 - py) * k);
        return { x, y, w: Math.min(src.width, (b.x1 + px) * k) - x, h: Math.min(src.height, (b.y1 + py) * k) - y };
      });
  }
  function cropCanvas(src, r) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(r.w)); c.height = Math.max(1, Math.round(r.h));
    c.getContext('2d').drawImage(src, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
    return c;
  }

  // Turn OCR output into candidate codes: one per text line, spaces removed.
  function extract(text) {
    const seen = new Set(), out = [];
    for (const line of String(text).split(/\n+/)) {
      const c = clean(line);
      if (c.length >= 5 && c.length <= 24 && !seen.has(c)) { seen.add(c); out.push(c); }
    }
    return out;
  }
  // Combine several readings: pick the most common length, then vote per character (weighted by confidence).
  function vote(reads) {
    reads = reads.filter(r => r.text.length >= 5);
    if (!reads.length) return '';
    const lens = {};
    reads.forEach(r => lens[r.text.length] = (lens[r.text.length] || 0) + r.conf + 1);
    const L = +Object.entries(lens).sort((a, b) => b[1] - a[1])[0][0];
    const same = reads.filter(r => r.text.length === L);
    let out = '';
    for (let i = 0; i < L; i++) {
      const v = {};
      same.forEach(r => v[r.text[i]] = (v[r.text[i]] || 0) + r.conf + 1);
      out += Object.entries(v).sort((a, b) => b[1] - a[1])[0][0];
    }
    return out;
  }

  // One code (camera box or a selection): read with several scale/deslant settings, then vote.
  // targetH = working height of the crop; shear undoes italic print (0 = upright fonts).
  const LINE_VARIANTS = [
    { targetH: 140, shear: 0.22 }, { targetH: 140, shear: 0.3 }, { targetH: 180, shear: 0.22 },
    { targetH: 140, shear: 0.15 }, { targetH: 160, shear: 0.26 }, { targetH: 180, shear: 0 }
  ];
  let scanToken = 0;
  async function recognize(canvas, mode) {
    const token = ++scanToken;
    setStatus('Loading scanner…');
    let worker;
    try { worker = await getWorker(); }
    catch (e) { return token === scanToken && setStatus(null, e.message || 'OCR engine failed to load.'); }
    if (token !== scanToken) return;

    // Returns readings for one line of text, best (voted) first; null if the scan was cancelled.
    async function readLine(src, variants, label) {
      const reads = [];
      for (let i = 0; i < variants.length; i++) {
        setStatus(`${label} ${i + 1}/${variants.length}`);
        const { data } = await worker.recognize(preprocess(src, { ...variants[i], band: true }));
        if (token !== scanToken) return null;
        const text = extract(data.text).sort((a, b) => b.length - a.length)[0] || '';
        reads.push({ text, conf: data.confidence });
      }
      const best = vote(reads);
      const others = reads.slice().sort((a, b) => b.conf - a.conf).map(r => r.text);
      // agreement score: how many readings share the voted length, weighted by their confidence
      const agree = reads.filter(r => r.text.length === best.length && best.length >= 5);
      const score = agree.reduce((s, r) => s + r.conf, 0) / reads.length;
      return { list: [...new Set([best, ...others])].filter(c => c.length >= 5), score };
    }

    let cands = [];
    try {
      await worker.setParameters({ tessedit_pageseg_mode: '7' });
      if (mode === 'line') {
        const r = await readLine(canvas, LINE_VARIANTS, 'Reading code…');
        if (!r) return;
        cands = r.list.slice(0, 4);
      } else {
        setStatus('Finding codes…');
        await new Promise(r => setTimeout(r, 30)); // let the status paint
        const lines = findLines(canvas).slice(0, 16);
        for (let i = 0; i < lines.length; i++) {
          const r = await readLine(cropCanvas(canvas, lines[i]), LINE_VARIANTS, `Reading line ${i + 1} of ${lines.length}…`);
          if (!r) return;
          if (r.list[0] && r.list[0].length >= 6 && r.score >= 35) cands.push(r.list[0]);
        }
        cands = [...new Set(cands)];
      }
    } catch (e) { console.warn(e); }
    if (token !== scanToken) return;
    if (!cands.length) {
      setStatus(null, 'Could not read a code. Get closer, add light, or type it below.');
      return;
    }
    setStatus(null);
    showCandidates(cands);
    $('#sheetLead').textContent = mode === 'line'
      ? 'Check it against the pack. Tap a character to swap look-alikes.'
      : `Found ${cands.length} code${cands.length === 1 ? '' : 's'}. Tap one, check it against the pack, then save. Tap a character to swap look-alikes.`;
  }

  /* ================= result sheet ================= */
  const sheet = $('#sheet'), scrim = $('#scrim'), codeInput = $('#codeInput');
  const sheetOpen = () => sheet.classList.contains('open');

  function openSheet({ image, manual } = {}) {
    scanToken++;
    $('#cands').innerHTML = '';
    codeInput.value = '';
    $('#noteInput').value = '';
    const pv = $('#preview');
    if (image) { pv.src = image; pv.hidden = false; } else { pv.hidden = true; pv.removeAttribute('src'); }
    $('#sheetTitle').textContent = manual ? 'Add a code' : 'Scanned code';
    $('#sheetLead').textContent = manual ? 'Type the code exactly as printed on the pack.' : 'Check it against the pack, then copy or save it.';
    setStatus(null);
    validate();
    sheet.classList.add('open'); scrim.classList.add('open');
    stopCamera();
    if (manual) setTimeout(() => codeInput.focus(), 250);
  }
  function closeSheet() {
    scanToken++;
    sheet.classList.remove('open'); scrim.classList.remove('open');
    codeInput.blur();
    if ($('#view-scan').classList.contains('active')) startCamera(true);
  }
  function setStatus(text, error) {
    const s = $('#status');
    if (text) { s.hidden = false; s.querySelector('.spinner').style.display = ''; $('#statusText').textContent = text; }
    else if (error) { s.hidden = false; s.querySelector('.spinner').style.display = 'none'; $('#statusText').textContent = error; }
    else s.hidden = true;
  }
  function showCandidates(list) {
    const box = $('#cands'); box.innerHTML = '';
    if (list.length > 1) {
      list.forEach((c, i) => {
        const b = document.createElement('button');
        b.className = 'cand' + (i === 0 ? ' active' : '');
        b.textContent = c;
        b.onclick = () => {
          $$('.cand').forEach(x => x.classList.remove('active'));
          b.classList.add('active'); codeInput.value = c; validate();
        };
        box.appendChild(b);
      });
    }
    codeInput.value = list[0];
    validate();
  }
  // Characters that dot-matrix print makes easy to confuse; tapping a tile cycles through its group.
  const LOOKALIKES = ['8B', '0ODQ', '1I', '5S3', '2Z', 'VUY', 'NWMX', '6G', '4A', '7T'];
  const altsFor = (ch) => LOOKALIKES.find(g => g.includes(ch)) || '';
  function renderTiles(v) {
    const box = $('#tiles');
    box.replaceChildren(...[...v].map((ch, i) => {
      const group = altsFor(ch);
      const b = el('button', { class: 'tile' + (group ? ' alt' : ''), type: 'button', title: group ? 'Tap to swap: ' + group.split('').join(' / ') : '' }, ch);
      if (!group) b.disabled = true;
      else b.addEventListener('click', () => {
        const next = group[(group.indexOf(ch) + 1) % group.length];
        codeInput.value = v.slice(0, i) + next + v.slice(i + 1);
        $$('.cand').forEach(x => x.classList.remove('active'));
        validate();
      });
      return b;
    }));
  }
  function validate() {
    const v = clean(codeInput.value);
    renderTiles(v);
    const help = $('#help');
    const dup = v && codes.find(c => c.code === v);
    help.classList.toggle('warn', !!dup);
    if (dup) help.textContent = 'Already saved on ' + fmtDate(dup.createdAt) + '.';
    else if (v) help.textContent = v.length + ' characters';
    else help.textContent = '';
    $('#copyBtn').disabled = !v;
    $('#saveBtn').disabled = !v || !!dup;
    return v;
  }
  codeInput.addEventListener('input', () => {
    const pos = codeInput.selectionStart;
    const before = codeInput.value;
    const after = before.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (after !== before) {
      codeInput.value = after;
      const p = Math.max(0, pos - (before.length - after.length));
      try { codeInput.setSelectionRange(p, p); } catch {}
    }
    $$('.cand').forEach(x => x.classList.toggle('active', x.textContent === after));
    validate();
  });
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#saveBtn').click(); });

  $('#copyBtn').addEventListener('click', async () => {
    const v = validate(); if (!v) return;
    toast(await copyText(v) ? 'Copied ' + v : 'Copy failed. Press and hold the code to copy it.');
  });
  $('#saveBtn').addEventListener('click', async () => {
    const v = validate(); if (!v || codes.some(c => c.code === v)) return;
    if (!CODE_RE.test(v)) return toast('Codes must be 4–32 letters or numbers');
    const btn = $('#saveBtn');
    if (btn.classList.contains('busy')) return;
    btn.classList.add('busy');
    try {
      const { code } = await api.call('POST', '/api/codes', { code: v, note: cleanNote($('#noteInput').value), collection: cleanCollection($('#collectionInput').value) });
      codes.unshift(code);
    } catch (e) { return toast(e.message); }
    finally { btn.classList.remove('busy'); }
    renderAll();
    toast('Saved ' + v, 'View', () => { closeSheet(); showTab('vault'); });
    // multi-code photo: drop the saved one and move on to the next
    const chips = $$('.cand');
    if (chips.length > 1) {
      const rest = chips.map(c => c.textContent).filter(c => !codes.some(x => x.code === c));
      if (rest.length) { showCandidates(rest); $('#noteInput').value = ''; return; }
    }
    closeSheet();
  });
  $('#againBtn').addEventListener('click', closeSheet);
  scrim.addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('#crop').classList.contains('open')) closeCrop();
    else if (sheetOpen()) closeSheet();
  });
  $('#manualBtn').addEventListener('click', () => openSheet({ manual: true }));

  /* ================= photo upload + crop ================= */
  const cropImg = $('#cropImg'), sel = $('#sel'), cropWrap = $('#cropWrap');
  let selRect = null, dragStart = null, srcCanvas = null;

  $('#uploadBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      srcCanvas = await fileToCanvas(f);
      cropImg.src = srcCanvas.toDataURL('image/jpeg', .9);
      selRect = null; sel.style.display = 'none'; $('#readSelBtn').disabled = true;
      $('#crop').classList.add('open');
      stopCamera();
    } catch { toast('Could not open that image'); }
  });
  function fileToCanvas(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const max = 2600, s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); resolve(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(); };
      img.src = url;
    });
  }
  function closeCrop() {
    $('#crop').classList.remove('open');
    if (!sheetOpen() && $('#view-scan').classList.contains('active')) startCamera(true);
  }
  $('#cropClose').addEventListener('click', closeCrop);

  const stage = $('#cropStage');
  function rel(e) {
    const r = cropImg.getBoundingClientRect();
    return { x: Math.min(r.width, Math.max(0, e.clientX - r.left)), y: Math.min(r.height, Math.max(0, e.clientY - r.top)), r };
  }
  stage.addEventListener('pointerdown', (e) => {
    dragStart = rel(e); stage.setPointerCapture(e.pointerId);
    selRect = null; sel.style.display = 'none';
  });
  stage.addEventListener('pointermove', (e) => {
    if (!dragStart) return;
    const p = rel(e);
    const x = Math.min(dragStart.x, p.x), y = Math.min(dragStart.y, p.y);
    const w = Math.abs(p.x - dragStart.x), h = Math.abs(p.y - dragStart.y);
    // offset of the image inside its wrapper
    const wr = cropWrap.getBoundingClientRect();
    Object.assign(sel.style, { display: 'block', left: (p.r.left - wr.left + x) + 'px', top: (p.r.top - wr.top + y) + 'px', width: w + 'px', height: h + 'px' });
    selRect = { x, y, w, h, dw: p.r.width, dh: p.r.height };
  });
  const endDrag = () => {
    dragStart = null;
    if (selRect && (selRect.w < 12 || selRect.h < 8)) { selRect = null; sel.style.display = 'none'; }
    $('#readSelBtn').disabled = !selRect;
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  $('#readSelBtn').addEventListener('click', () => {
    if (!selRect || !srcCanvas) return;
    const kx = srcCanvas.width / selRect.dw, ky = srcCanvas.height / selRect.dh;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(selRect.w * kx)); c.height = Math.max(1, Math.round(selRect.h * ky));
    c.getContext('2d').drawImage(srcCanvas, selRect.x * kx, selRect.y * ky, c.width, c.height, 0, 0, c.width, c.height);
    $('#crop').classList.remove('open');
    openSheet({ image: c.toDataURL('image/jpeg', .85) });
    // a tall selection probably holds several lines
    recognize(c, c.height / c.width > 0.45 ? 'block' : 'line');
  });
  $('#readAllBtn').addEventListener('click', () => {
    if (!srcCanvas) return;
    $('#crop').classList.remove('open');
    openSheet({ image: srcCanvas.toDataURL('image/jpeg', .7) });
    recognize(srcCanvas, 'block');
  });

  /* ================= saved list ================= */
  let filter = 'all', query = '', collection = null; // collection: null = all codes
  $('#collections').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    collection = b.dataset.collection ?? null;
    renderList();
  });
  $('#filters').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    filter = b.dataset.filter;
    $$('#filters button').forEach(x => x.classList.toggle('active', x === b));
    renderList();
  });
  $('#searchInput').addEventListener('input', (e) => { query = clean(e.target.value) || e.target.value.trim().toUpperCase(); renderList(); });

  function fmtDate(ts) {
    const d = new Date(ts), now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const y = new Date(now); y.setDate(now.getDate() - 1);
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (sameDay) return 'Today, ' + time;
    if (d.toDateString() === y.toDateString()) return 'Yesterday, ' + time;
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  }
  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'html') n.innerHTML = v;
      else n.setAttribute(k, v);
    }
    kids.flat().forEach(k => k != null && n.append(k));
    return n;
  }
  const icon = (id) => el('span', { class: 'ico', html: `<svg><use href="#i-${id}"/></svg>` });

  function itemNode(c, compact) {
    const copyBtn = el('button', { class: 'copy-btn', 'aria-label': 'Copy ' + c.code }, icon('copy'), 'Copy');
    copyBtn.addEventListener('click', async () => {
      if (await copyText(c.code)) {
        copyBtn.classList.add('done'); copyBtn.replaceChildren(icon('check'), 'Copied');
        setTimeout(() => { copyBtn.classList.remove('done'); copyBtn.replaceChildren(icon('copy'), 'Copy'); }, 1500);
        if (!c.used && !compact) toast('Copied ' + c.code, 'Mark used', () => toggleUsed(c.id));
      } else toast('Copy failed. Press and hold the code to copy it.');
    });
    const meta = el('div', { class: 'meta' }, el('span', {}, fmtDate(c.createdAt)));
    if (c.collection && !compact) meta.append(el('span', { class: 'note' }, '· ' + c.collection));
    if (c.note) meta.append(el('span', { class: 'note' }, '· ' + c.note));
    if (c.used) meta.append(el('span', {}, '· Used'));
    const actions = el('div', { class: 'item-actions' }, copyBtn);
    if (!compact) {
      actions.append(
        el('button', { class: 'icon-btn', title: 'Move to collection', 'aria-label': 'Move ' + c.code + ' to a collection', onclick: () => openMove(c.id) }, icon('folder')),
        el('button', { class: 'icon-btn', title: c.used ? 'Mark as unused' : 'Mark as used', 'aria-label': 'Toggle used', onclick: () => toggleUsed(c.id) }, icon(c.used ? 'undo' : 'done')),
        el('button', { class: 'icon-btn', title: 'Delete', 'aria-label': 'Delete ' + c.code, onclick: () => remove(c.id) }, icon('trash'))
      );
    }
    return el('div', { class: 'item' + (c.used ? ' used' : '') },
      el('div', { class: 'item-main' }, el('div', { class: 'code' }, c.code), meta), actions);
  }

  function renderList() {
    const list = $('#list'); list.replaceChildren();
    const unused = codes.filter(c => !c.used).length;
    $('#vaultSub').textContent = `${codes.length} code${codes.length === 1 ? '' : 's'} · ${unused} unused`;
    $('#exportBtn').disabled = !codes.length;
    const names = collectionNames();
    if (collection !== null && !names.includes(collection)) collection = null; // its last code moved or was deleted
    const chip = (label, value) => el('button', { 'aria-pressed': String(collection === value), class: collection === value ? 'active' : '', ...(value === null ? {} : { 'data-collection': value }) }, label);
    $('#collections').replaceChildren(chip('All collections', null), ...names.map(n => chip(n, n)));
    $('#collections').hidden = !names.length;
    $('#copyAllBtn').disabled = !inCollection().some(c => !c.used);
    let rows = inCollection().filter(c => filter === 'all' || (filter === 'used' ? c.used : !c.used));
    if (query) rows = rows.filter(c => c.code.includes(query) || [c.note, c.collection].some(s => (s || '').toUpperCase().includes(query)));
    if (!rows.length) {
      list.append(el('div', { class: 'empty span-all' },
        el('span', { html: '<svg><use href="#i-box"/></svg>' }),
        el('h3', {}, codes.length ? 'No matches' : 'No codes yet'),
        el('div', {}, codes.length ? 'Try a different search or filter.' : 'Codes you save after scanning will show up here.')));
      return;
    }
    rows.forEach(c => list.append(itemNode(c)));
  }
  const inCollection = () => collection === null ? codes : codes.filter(c => c.collection === collection);
  function renderRecent() {
    const wrap = $('#recentWrap'), box = $('#recent');
    const top = codes.filter(c => !c.used).slice(0, 3);
    wrap.hidden = !top.length;
    box.replaceChildren(...top.map(c => itemNode(c, true)));
  }
  function renderCount() {
    const n = codes.filter(c => !c.used).length;
    $$('[data-count]').forEach(b => b.textContent = n ? String(n) : '');
  }
  function renderAll() {
    $('#collectionList').replaceChildren(...collectionNames().map(n => el('option', { value: n })));
    renderCount(); renderRecent();
    if ($('#view-vault').classList.contains('active')) renderList();
  }

  function rerender() { renderAll(); renderList(); }
  async function toggleUsed(id) {
    const c = codes.find(x => x.id === id); if (!c) return;
    try {
      const { code } = await api.call('PATCH', '/api/codes/' + encodeURIComponent(id), { used: !c.used });
      Object.assign(c, code);
    } catch (e) { toast(e.message); }
    rerender();
  }
  const moveDialog = $('#moveDialog');
  let moving = null;
  function openMove(id) {
    moving = codes.find(x => x.id === id); if (!moving) return;
    $('#moveLead').textContent = moving.code + (moving.collection ? ' is in ' + moving.collection + '.' : ' is not in a collection.');
    $('#moveInput').value = '';
    const pick = (label, value) => el('button', { class: moving.collection === value ? 'active' : '', 'data-collection': value }, label);
    $('#movePick').replaceChildren(...collectionNames().map(n => pick(n, n)), ...(moving.collection ? [pick('No collection', '')] : []));
    moveDialog.showModal();
  }
  $('#moveForm').addEventListener('submit', async (e) => {
    const b = e.submitter, c = moving;
    if (!b || b.value === 'cancel' || !c) return;
    const name = b.id === 'moveNewBtn' ? cleanCollection($('#moveInput').value) : b.dataset.collection;
    if (b.id === 'moveNewBtn' && !name) { e.preventDefault(); $('#moveInput').focus(); return; } // keep the dialog open
    if (name === c.collection) return;
    try {
      const { code } = await api.call('PATCH', '/api/codes/' + encodeURIComponent(c.id), { collection: name });
      Object.assign(c, code);
      toast(name ? `Moved ${c.code} to ${name}` : `Took ${c.code} out of its collection`);
    } catch (err) { toast(err.message); }
    rerender();
  });

  async function remove(id) {
    const i = codes.findIndex(x => x.id === id); if (i < 0) return;
    const gone = codes[i];
    try { await api.call('DELETE', '/api/codes/' + encodeURIComponent(id)); }
    catch (e) { return toast(e.message); }
    codes.splice(codes.indexOf(gone), 1);
    rerender();
    toast('Deleted ' + gone.code, 'Undo', async () => {
      try {
        const { code } = await api.call('POST', '/api/codes', { code: gone.code, note: gone.note || '', collection: gone.collection || '', used: gone.used, createdAt: gone.createdAt });
        codes.splice(Math.min(i, codes.length), 0, code);
        rerender();
      } catch (e) { toast(e.message); }
    });
  }

  // Sends codes to the server in batches; returns how many were new.
  async function importItems(items) {
    const seen = new Set(), valid = [];
    let invalid = 0;
    for (const x of items) {
      const code = clean(x && x.code);
      if (!CODE_RE.test(code)) { invalid++; continue; }
      if (seen.has(code)) continue;
      seen.add(code);
      const t = Number(x.createdAt);
      valid.push({
        code,
        note: cleanNote(typeof x.note === 'string' ? x.note : ''),
        collection: cleanCollection(typeof x.collection === 'string' ? x.collection : ''),
        used: x.used === true,
        ...(Number.isInteger(t) && t >= Date.UTC(2020, 0, 1) && t <= Date.now() ? { createdAt: t } : {}),
      });
    }
    let added = 0;
    for (let i = 0; i < valid.length; i += 1000) {
      const r = await api.call('POST', '/api/codes/import', { codes: valid.slice(i, i + 1000) });
      added += r.added;
    }
    await loadCodes();
    return { added, invalid };
  }
  async function loadCodes() {
    const r = await api.call('GET', '/api/codes');
    codes = r.codes;
    rerender();
  }

  $('#copyAllBtn').addEventListener('click', async () => {
    const list = inCollection().filter(c => !c.used).map(c => c.code);
    if (!list.length) return;
    toast(await copyText(list.join('\n')) ? `Copied ${list.length} code${list.length === 1 ? '' : 's'}` : 'Copy failed');
  });
  $('#exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ app: 'PackScanner', exportedAt: new Date().toISOString(), codes }, null, 2)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: `packscanner-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('Backup downloaded');
  });
  $('#importBtn').addEventListener('click', () => $('#importInput').click());
  $('#importInput').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0]; e.target.value = '';
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) return toast('That file is too big (max 2 MB)');
    let incoming;
    try {
      const text = await f.text();
      try {
        const j = JSON.parse(text);
        incoming = (Array.isArray(j) ? j : (j && Array.isArray(j.codes) ? j.codes : [])).map(x => typeof x === 'string' ? { code: x } : x);
      } catch {
        incoming = text.split(/\r?\n/).map(code => ({ code })); // plain text: one code per line
      }
    } catch { return toast('Could not read that file'); }
    try {
      const { added, invalid } = await importItems(incoming.slice(0, 10000));
      toast(added ? `Imported ${added} code${added === 1 ? '' : 's'}${invalid ? ` (${invalid} invalid skipped)` : ''}` : 'Nothing new to import');
    } catch (e) { toast(e.message); }
  });

  /* ================= old on-device codes ================= */
  function showMigrateBanner() {
    const n = legacyCodes().length;
    $('#migrateBanner').hidden = !n;
    if (n) $('#migrateText').textContent = `${n} code${n === 1 ? ' is' : 's are'} saved only on this device. Import ${n === 1 ? 'it' : 'them'} into your account?`;
  }
  $('#migrateBtn').addEventListener('click', async () => {
    const btn = $('#migrateBtn');
    btn.classList.add('busy');
    try {
      const { added } = await importItems(legacyCodes());
      try { localStorage.removeItem(LEGACY_KEY); } catch {}
      showMigrateBanner();
      toast(`Imported ${added} code${added === 1 ? '' : 's'} into your account`);
    } catch (e) { toast(e.message); }
    finally { btn.classList.remove('busy'); }
  });
  $('#migrateDismiss').addEventListener('click', () => { $('#migrateBanner').hidden = true; });

  /* ================= sign in / create account / forgot / reset ================= */
  // Accounts are shared with Flashtastic through Supabase; these mirror its rules and messages.
  let authMode = 'login';
  let recovering = false; // arrived from a password-reset email
  const authForm = $('#authForm'), authEmail = $('#authEmail'), authUser = $('#authUser'), authName = $('#authName'), authPass = $('#authPass');
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const USER_RE = /^[a-z0-9_]{3,24}$/;
  const RESERVED = new Set(['admin', 'administrator', 'root', 'system', 'support', 'help', 'flashtastic', 'moderator', 'api', 'null', 'undefined', 'me', 'settings']);
  const COMMON = new Set(['password123', 'password1234', 'qwerty12345', '1234567890', '123456789a', 'iloveyou123', 'welcome123', 'admin12345', 'letmein123', 'passw0rd123', 'flashtastic1', 'flashtastic123']);
  const TOO_MANY = 'Too many attempts. Please wait a few minutes and try again.';
  const GENERIC = 'Something went wrong. Please try again.';
  function passwordProblem(p) {
    if (p.length < 10) return 'Use at least 10 characters';
    if (new TextEncoder().encode(p).length > 72) return 'Password is too long (max 72 bytes)';
    if (!(/[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p))) return 'Use upper and lower case letters and a number';
    if (COMMON.has(p.toLowerCase())) return 'That password is too common';
    return '';
  }

  function setFieldErrors(form, fields) {
    form.querySelectorAll('[data-err]').forEach(p => {
      p.textContent = (fields && fields[p.dataset.err]) || '';
      const input = p.previousElementSibling && p.previousElementSibling.matches('input') ? p.previousElementSibling : p.previousElementSibling && p.previousElementSibling.querySelector('input');
      if (input) input.classList.toggle('invalid', !!(fields && fields[p.dataset.err]));
    });
  }
  const SUBMIT = { login: 'Sign in', register: 'Create account', forgot: 'Send reset link', reset: 'Save new password' };
  function setAuthMode(mode, note) {
    authMode = mode;
    $$('[data-auth]').forEach(b => { b.classList.toggle('active', b.dataset.auth === mode); b.setAttribute('aria-selected', String(b.dataset.auth === mode)); });
    authForm.querySelectorAll('[data-modes]').forEach(el => { el.hidden = !el.dataset.modes.split(' ').includes(mode); });
    $('.seg').hidden = mode === 'forgot' || mode === 'reset';
    $('#authTitle').textContent = mode === 'forgot' ? 'Reset your password' : 'Choose a new password';
    $('#authPassLabel').textContent = mode === 'reset' ? 'New password' : 'Password';
    $('#authSubmit').textContent = SUBMIT[mode];
    authPass.setAttribute('autocomplete', mode === 'login' ? 'current-password' : 'new-password');
    $('#pwHint').hidden = $('#pwMeter').hidden = mode === 'login';
    $('#authNote').textContent = note || '';
    $('#authNote').hidden = !note;
    $('#authErr').textContent = '';
    setFieldErrors(authForm, {});
    updateMeter();
  }
  $$('[data-auth]').forEach(b => b.addEventListener('click', () => setAuthMode(b.dataset.auth)));
  $$('[data-auth-go]').forEach(b => b.addEventListener('click', () => setAuthMode(b.dataset.authGo)));
  $('#pwToggle').addEventListener('click', () => {
    const show = authPass.type === 'password';
    authPass.type = show ? 'text' : 'password';
    $('#pwToggle').setAttribute('aria-pressed', String(show));
    $('#pwToggle').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  function strength(p) {
    if (!p) return 0;
    let s = 0;
    if (p.length >= 10) s++;
    if (p.length >= 14) s++;
    if (/[a-z]/.test(p) && /[A-Z]/.test(p)) s++;
    if (/\d/.test(p) && /[^A-Za-z0-9]/.test(p)) s++;
    if (p.length < 10) s = Math.min(s, 1);
    return Math.max(1, Math.min(4, s));
  }
  function updateMeter() {
    $('#pwBar').className = authMode !== 'login' && authPass.value ? 's' + strength(authPass.value) : '';
  }
  authPass.addEventListener('input', updateMeter);
  // clear a field's error as soon as the user edits it
  document.addEventListener('input', (e) => {
    const input = e.target.closest('form input');
    if (!input) return;
    input.classList.remove('invalid');
    const holder = input.closest('.pw-wrap') || input;
    const err = holder.nextElementSibling;
    if (err && err.matches('[data-err]')) err.textContent = '';
  });

  async function submitAuth() {
    const email = authEmail.value.trim().toLowerCase(), password = authPass.value;
    const username = authUser.value.trim().toLowerCase(), displayName = authName.value.trim();
    const errs = {};
    if (authMode !== 'reset' && !EMAIL_RE.test(email)) errs.email = 'Enter a valid email address';
    if (authMode === 'register') {
      if (!USER_RE.test(username)) errs.username = '3–24 characters: letters, numbers and _';
      else if (RESERVED.has(username)) errs.username = 'That username is reserved';
      if (!displayName) errs.displayName = 'Enter a display name';
    }
    if (authMode === 'login' && !password) errs.password = 'Enter your password';
    if ((authMode === 'register' || authMode === 'reset') && passwordProblem(password)) errs.password = passwordProblem(password);
    setFieldErrors(authForm, errs);
    $('#authErr').textContent = '';
    if (Object.keys(errs).length) return;

    if (authMode === 'login') {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (!error) { authPass.value = ''; return; } // onAuthStateChange takes it from here
      if (error.code === 'email_not_confirmed') throw new Error('Please confirm your email first. Check your inbox for the link.');
      if (error.status === 429) throw new Error(TOO_MANY);
      throw new Error('Invalid email or password.'); // one message for unknown email and wrong password
    }
    if (authMode === 'register') {
      const check = await api.call('POST', '/api/signup-check', { email, username });
      if (!check.invited) return setFieldErrors(authForm, { email: 'This email hasn’t been invited. Ask the admin to add you.' });
      if (check.usernameTaken) return setFieldErrors(authForm, { username: 'That username is taken' });
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { emailRedirectTo: location.origin + '/', data: { username, display_name: displayName } },
      });
      if (error) {
        if (error.code === 'weak_password') return setFieldErrors(authForm, { password: 'Choose a stronger password' });
        if (error.status === 429) throw new Error(TOO_MANY);
        // Same response whether or not the email already has an account (no account enumeration).
        if (error.code !== 'user_already_exists' && error.code !== 'email_exists') throw new Error(GENERIC);
      }
      authPass.value = '';
      if (!data || !data.session) setAuthMode('login', 'Check your inbox: we sent a link to confirm your email. Then sign in here.');
      return;
    }
    if (authMode === 'forgot') {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/?reset=1' });
      if (error && error.status === 429) throw new Error(TOO_MANY);
      setAuthMode('login', 'If that email has an account, a reset link is on its way. Open it on this device.');
      return;
    }
    // reset: we have a recovery session from the emailed link
    const { error } = await sb.auth.updateUser({ password });
    if (error) {
      if (error.code === 'same_password') return setFieldErrors(authForm, { password: 'Choose a different password' });
      if (error.code === 'weak_password') return setFieldErrors(authForm, { password: 'Choose a stronger password' });
      throw new Error('Your reset link has expired. Request a new one.');
    }
    await sb.auth.signOut({ scope: 'others' });
    recovering = false;
    authPass.value = '';
    const { data } = await sb.auth.getSession();
    if (data.session) { await signedIn(data.session.user); toast('Password updated. Other devices were signed out.'); }
  }
  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!sb) { $('#authErr').textContent = 'Can’t reach the server. Check your connection.'; return; }
    const btn = $('#authSubmit');
    btn.classList.add('busy');
    try { await submitAuth(); }
    catch (err) { setFieldErrors(authForm, err.fields); $('#authErr').textContent = err.message || GENERIC; }
    finally { btn.classList.remove('busy'); }
  });

  /* ================= account ================= */
  const accountSheet = $('#accountSheet');
  function openAccount() {
    closeSheet();
    $('#accUser').textContent = currentEmail || '';
    ['#pwForm', '#delForm'].forEach(f => { $(f).reset(); setFieldErrors($(f), {}); });
    $('#pwErr').textContent = $('#delErr').textContent = '';
    $$('.acc-section').forEach(d => d.open = false);
    accountSheet.classList.add('open'); scrim.classList.add('open');
  }
  function closeAccount() {
    if (!accountSheet.classList.contains('open')) return;
    accountSheet.classList.remove('open');
    if (!sheetOpen()) scrim.classList.remove('open');
  }
  $('#accountBtn').addEventListener('click', openAccount);
  scrim.addEventListener('click', closeAccount);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAccount(); });

  // Proves the password (and gives the fresh session Supabase wants before a password change).
  const reauth = async (password) => !(await sb.auth.signInWithPassword({ email: currentEmail, password })).error;

  $('#logoutBtn').addEventListener('click', async () => {
    await sb.auth.signOut({ scope: 'local' }).catch(() => {});
    signedOut();
  });
  $('#logoutAllBtn').addEventListener('click', async () => {
    if (!window.confirm('Sign out of PackScanner and Flashtastic on every device?')) return;
    const { error } = await sb.auth.signOut({ scope: 'global' });
    if (error) { toast(GENERIC); return; }
    signedOut('You were signed out on every device.');
  });
  $('#pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const currentPassword = $('#curPass').value, newPassword = $('#newPass').value;
    const errs = {};
    if (!currentPassword) errs.currentPassword = 'Enter your current password';
    if (passwordProblem(newPassword)) errs.newPassword = passwordProblem(newPassword);
    else if (newPassword === currentPassword) errs.newPassword = 'Choose a different password';
    setFieldErrors($('#pwForm'), errs);
    $('#pwErr').textContent = '';
    if (Object.keys(errs).length) return;
    if (!(await reauth(currentPassword))) return setFieldErrors($('#pwForm'), { currentPassword: 'Current password is incorrect' });
    const { error } = await sb.auth.updateUser({ password: newPassword });
    if (error) {
      if (error.code === 'weak_password') return setFieldErrors($('#pwForm'), { newPassword: 'Choose a stronger password' });
      $('#pwErr').textContent = GENERIC;
      return;
    }
    await sb.auth.signOut({ scope: 'others' }); // kick out every other device that had the old password
    closeAccount();
    toast('Password changed. Other devices were signed out.');
  });
  $('#delForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = $('#delPass').value;
    if (!password) { $('#delErr').textContent = 'Enter your password'; return; }
    if (!window.confirm('Delete every code you saved in PackScanner? This cannot be undone.')) return;
    if (!(await reauth(password))) { $('#delErr').textContent = 'Password is incorrect'; return; }
    try {
      const { deleted } = await api.call('DELETE', '/api/codes');
      codes = []; rerender(); closeAccount();
      toast(`Deleted ${deleted} code${deleted === 1 ? '' : 's'}`);
    } catch (err) { $('#delErr').textContent = err.message; }
  });

  /* ================= session state ================= */
  let currentUserId = null, currentEmail = null;
  async function signedIn(user) {
    currentUserId = user.id;
    currentEmail = user.email;
    $('#accountName').textContent = (user.user_metadata && user.user_metadata.username) || user.email;
    document.body.className = 'signed-in';
    showTab('scan');
    try { await loadCodes(); } catch (e) { toast(e.message); }
    showMigrateBanner();
    setTimeout(() => getWorker().catch(() => {}), 1200); // warm up the OCR engine
  }
  function signedOut(message) {
    currentUserId = null; currentEmail = null;
    if (document.body.classList.contains('signed-out')) return;
    document.body.className = 'signed-out';
    codes = [];
    stopCamera(); closeSheet(); closeAccount();
    $('#crop').classList.remove('open');
    moveDialog.close();
    $('#collectionInput').value = ''; // kept between scans, but not for the next account
    rerender();
    setAuthMode('login');
    if (message) $('#authErr').textContent = message;
  }
  const isSignedIn = () => document.body.classList.contains('signed-in');

  function onAuth(event, session) {
    if (!session) return signedOut();
    if (recovering) { if (!isSignedIn()) { document.body.className = 'signed-out'; setAuthMode('reset'); } return; }
    if (session.user.id !== currentUserId) signedIn(session.user);
  }

  /* ================= init ================= */
  (async () => {
    const params = new URLSearchParams(location.search);
    recovering = params.has('reset');
    const linkError = params.get('error_description');
    try {
      const cfg = await api.call('GET', '/api/config');
      sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
        auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
      });
      await sb.auth.getSession(); // finishes the email-link sign-in (?code=...) before we look
    } catch {
      document.body.className = ''; signedOut('Can’t reach the server. Check your connection.');
      return;
    }
    if (location.search) history.replaceState(null, '', location.pathname); // drop ?code= / ?reset= from the address bar
    // Supabase runs callbacks inside its lock; defer so our handler can call back into it.
    sb.auth.onAuthStateChange((event, session) => setTimeout(() => onAuth(event, session)));
    const { data } = await sb.auth.getSession();
    if (!data.session) {
      document.body.className = '';
      signedOut(linkError ? 'That link is invalid or has expired. Request a new one.' : (recovering ? 'Your reset link has expired. Request a new one.' : ''));
    }
  })();
})();
