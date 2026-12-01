'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { filterParts, findLineBoxes, sameCode } = require('../public/ocr.js');

// A binarised label: solid logo-bar chunks above and below a row of open, letter-like strokes.
function label() {
  const w = 400, h = 120, bin = new Uint8Array(w * h);
  const rect = (x0, y0, rw, rh, stroke) => {
    for (let y = y0; y < y0 + rh; y++) for (let x = x0; x < x0 + rw; x++) {
      const edge = x < x0 + stroke || x >= x0 + rw - stroke || y < y0 + stroke || y >= y0 + rh - stroke;
      if (!stroke || edge) bin[y * w + x] = 1;
    }
  };
  for (let i = 0; i < 8; i++) { rect(20 + i * 40, 10, 14, 20); rect(20 + i * 40, 90, 14, 20); } // bars
  for (let i = 0; i < 10; i++) rect(20 + i * 30, 50, 14, 20, 2);                                 // code
  return { w, h, bin };
}
const inkRows = (bin, w, y0, y1) => { let n = 0; for (let p = y0 * w; p < y1 * w; p++) n += bin[p]; return n; };

test('the line picker keeps the dotted code, not the bolder logo bars around it', () => {
  const { w, h, bin } = label();
  const out = filterParts(bin, w, h, true);
  assert.ok(inkRows(out, w, 50, 70) > 0, 'code row was dropped');
  assert.equal(inkRows(out, w, 0, 40), 0, 'top bars were kept');
  assert.equal(inkRows(out, w, 80, 120), 0, 'bottom bars were kept');
});

// A grey close-up photo: one dot-matrix code filling ~12% of the height, with a wide gap after the 5th character.
function closeUp() {
  const w = 600, h = 200, g = new Float32Array(w * h).fill(230);
  let x = 60;
  for (let ch = 0; ch < 10; ch++) {
    for (let col = 0; col < 3; col++) for (let row = 0; row < 5; row++)       // 3x5 grid of 3px dots
      for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) g[(90 + row * 5 + dy) * w + x + col * 5 + dx] = 90;
    x += ch === 4 ? 45 : 20;
  }
  return { w, h, g };
}

test('the line finder finds a close-up code as one line, even when the print has a gap', () => {
  const { w, h, g } = closeUp();
  const boxes = findLineBoxes(g, w, h);
  assert.equal(boxes.length, 1);
  const [b] = boxes;
  assert.ok(b.x0 <= 60 && b.x1 >= 277, `box ${b.x0}-${b.x1} should span the whole code (60-277)`);
  assert.ok(b.y0 <= 90 && b.y1 >= 112, `box ${b.y0}-${b.y1} should span the code's height (90-113)`);
});

test('auto-capture waits until two quick reads agree on a code', () => {
  assert.equal(sameCode('XFS26CSUU4', 'XFS26CSUU4'), true);
  assert.equal(sameCode('XFS26CSUU4', 'XFSZ6CSUU4'), true, 'one look-alike apart still counts: the full read fixes it');
  assert.equal(sameCode('XFS26CSUU4', 'XFSZGCSUU4'), false, 'two characters apart');
  assert.equal(sameCode('XFS26CSUU4', 'XFS26CSUU'), false, 'different length');
  assert.equal(sameCode('IIIV0', 'IIIV0'), false, 'too short to be a pack code');
  assert.equal(sameCode('', ''), false);
});
