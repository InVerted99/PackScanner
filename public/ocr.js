// Pure image and text helpers for the scanner. Loaded by the page (window.PackOCR) and by the Node tests.
(function (root) {
  'use strict';
  const clean = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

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
      // Count open, stroke-like shapes, not ink: solid logo-bar chunks would outweigh faint dot-matrix print.
      parts.forEach((c, i) => { if (keep[i]) for (let y = c.y0; y <= c.y1; y++) prof[y] += 1 - c.a / (c.pw * c.ph); });
      let by = 0;
      for (let y = 0; y < h; y++) if (prof[y] > prof[by]) by = y;
      parts.forEach((c, i) => { if (keep[i] && (c.y1 < by - charH * 0.9 || c.y0 > by + charH * 0.9)) keep[i] = false; });
    }
    const out = new Uint8Array(w * h);
    for (let p = 0; p < bin.length; p++) if (lab[p] >= 0 && keep[lab[p]]) out[p] = 1;
    return out;
  }

  // Find printed lines in a grey image: smear ink sideways so each line becomes one wide blob,
  // then return the boxes shaped like a code (in this image's pixels).
  function findLineBoxes(g, w, h) {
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
    const found = boxes
      .filter(b => {
        const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1, density = b.ink / (bw * bh);
        return bh >= 8 && bh <= h * 0.25 && density > 0.08 && density < 0.6;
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
    // shape check after merging: gaps in dot-matrix print split one code into short pieces
    return merged.filter(b => {
      const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
      return bw >= bh * 4 && bw <= bh * 20 && bw < w * 0.9;
    });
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
  // Auto-capture: two quick reads name the same code (one look-alike apart is fine; the full read settles it).
  function sameCode(a, b) {
    if (a.length < 6 || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
    return diff <= 1;
  }

  const api = { boxBlur, filterParts, findLineBoxes, extract, vote, sameCode };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PackOCR = api;
})(this);
