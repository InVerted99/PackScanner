'use strict';
const express = require('express');
const crypto = require('crypto');
const config = require('../config');
const { q } = require('../db');
const { encrypt, decrypt, codeFingerprint } = require('../crypto');
const { schemas, validate } = require('../validate');
const { limits } = require('../security');
const { requireUser } = require('../auth');

const router = express.Router();
router.use(requireUser);

function toJson(row, userId) {
  return {
    id: row.id,
    code: decrypt(row.code_enc, userId),
    note: row.note_enc ? decrypt(row.note_enc, userId) : '',
    collection: row.collection_enc ? decrypt(row.collection_enc, userId) : '',
    used: !!row.used,
    createdAt: Number(row.created_at),
  };
}

function rowFor(userId, item) {
  return {
    id: crypto.randomUUID(),
    userId,
    fingerprint: codeFingerprint(userId, item.code),
    codeEnc: encrypt(item.code, userId),
    noteEnc: item.note ? encrypt(item.note, userId) : null,
    collectionEnc: item.collection ? encrypt(item.collection, userId) : null,
    used: item.used ? 1 : 0,
    createdAt: item.createdAt || Date.now(),
  };
}

router.get('/', async (req, res) => {
  const rows = await q.listCodes(req.user.id);
  res.json({ codes: rows.map(r => toJson(r, req.user.id)) });
});

router.post('/', limits.writes, validate(schemas.createCode), async (req, res) => {
  const userId = req.user.id;
  if ((await q.countCodes(userId)) >= config.maxCodesPerUser) {
    return res.status(409).json({ error: `You can save up to ${config.maxCodesPerUser} codes. Delete some first.` });
  }
  const row = rowFor(userId, req.body);
  if ((await q.insertCode(row)) === 0) {
    return res.status(409).json({ error: 'You already saved this code', fields: { code: 'You already saved this code' } });
  }
  res.status(201).json({ code: toJson(await q.codeById(row.id, userId), userId) });
});

router.post('/import', limits.writes, validate(schemas.importCodes), async (req, res) => {
  const userId = req.user.id;
  const room = Math.max(0, config.maxCodesPerUser - (await q.countCodes(userId)));
  const items = req.body.codes.slice(0, room);
  const results = await q.insertCodes(items.map(item => rowFor(userId, item))); // one atomic batch
  const added = results.filter(n => n > 0).length;
  res.json({ added, skipped: req.body.codes.length - added });
});

router.patch('/:id', limits.writes, validate(schemas.idParam, 'params'), validate(schemas.updateCode), async (req, res) => {
  const userId = req.user.id, id = req.valid.params.id;
  const row = await q.codeById(id, userId);
  if (!row) return res.status(404).json({ error: 'Code not found' });
  const used = req.body.used !== undefined ? (req.body.used ? 1 : 0) : Number(row.used);
  // A field left out keeps its stored value; an empty string clears it.
  const field = (value, stored) => value !== undefined ? (value ? encrypt(value, userId) : null) : (stored ? Buffer.from(stored) : null);
  await q.updateCode(id, userId, used, field(req.body.note, row.note_enc), field(req.body.collection, row.collection_enc));
  res.json({ code: toJson(await q.codeById(id, userId), userId) });
});

// "Delete all my PackScanner data". The account itself is shared with Flashtastic and is deleted there.
router.delete('/', limits.writes, async (req, res) => {
  res.json({ deleted: await q.deleteAllCodes(req.user.id) });
});

router.delete('/:id', limits.writes, validate(schemas.idParam, 'params'), async (req, res) => {
  if (!(await q.deleteCode(req.valid.params.id, req.user.id))) return res.status(404).json({ error: 'Code not found' });
  res.json({ ok: true });
});

module.exports = router;
