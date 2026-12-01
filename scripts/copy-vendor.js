'use strict';
// Copies the OCR engine (Tesseract.js) into public/vendor so the site loads no third-party scripts.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const nm = path.join(root, 'node_modules');
const out = path.join(root, 'public', 'vendor');

const files = [
  ['tesseract.js/dist/tesseract.min.js', 'tesseract/tesseract.min.js'],
  ['tesseract.js/dist/worker.min.js', 'tesseract/worker.min.js'],
  ['tesseract.js-core/tesseract-core.wasm.js', 'tesseract-core/tesseract-core.wasm.js'],
  ['tesseract.js-core/tesseract-core-simd.wasm.js', 'tesseract-core/tesseract-core-simd.wasm.js'],
  ['@tesseract.js-data/eng/4.0.0/eng.traineddata.gz', 'lang/eng.traineddata.gz'],
];

for (const [from, to] of files) {
  const src = path.join(nm, from), dst = path.join(out, to);
  if (!fs.existsSync(src)) { console.error(`[copy-vendor] missing ${from}; run npm install`); process.exit(1); }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}
console.log('[copy-vendor] OCR engine copied to public/vendor');
