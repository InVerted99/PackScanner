'use strict';
const { z } = require('zod');

// Control characters, zero-width and bidi-override characters (used for spoofing) are stripped from free text.
const UNSAFE_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;

// Same rules as Flashtastic's sign-up (lib/validation.ts), since both apps share one account.
const email = z.string().trim().toLowerCase().max(254, 'Email is too long').pipe(z.email('Enter a valid email address'));
const RESERVED = new Set(['admin', 'administrator', 'root', 'system', 'support', 'help', 'flashtastic', 'moderator', 'api', 'null', 'undefined', 'me', 'settings']);
const username = z.string().trim().toLowerCase()
  .regex(/^[a-z0-9_]{3,24}$/, '3–24 characters: letters, numbers and _')
  .refine(u => !RESERVED.has(u), 'That username is reserved');

const code = z.string()
  .trim()
  .transform(s => s.toUpperCase().replace(/[\s-]/g, ''))
  .pipe(z.string()
    .min(4, 'Code must be at least 4 characters')
    .max(32, 'Code must be at most 32 characters')
    .regex(/^[A-Z0-9]+$/, 'Code can only contain letters A–Z and numbers 0–9'));

const note = z.string()
  .max(200, 'Note is too long')
  .transform(s => s.replace(UNSAFE_CHARS, '').replace(/\s+/g, ' ').trim())
  .pipe(z.string().max(80, 'Note must be at most 80 characters'));

const collection = z.string()
  .max(100, 'Collection name is too long')
  .transform(s => s.replace(UNSAFE_CHARS, '').replace(/\s+/g, ' ').trim())
  .pipe(z.string().max(40, 'Collection name must be at most 40 characters'));

const createdAt = z.number().int()
  .refine(t => t >= Date.UTC(2020, 0, 1) && t <= Date.now() + 24 * 3600 * 1000, 'Invalid date');

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'Invalid id');

const codeItem = z.strictObject({
  code,
  note: note.optional(),
  collection: collection.optional(),
  used: z.boolean().optional(),
  createdAt: createdAt.optional(),
});

const schemas = {
  signupCheck: z.strictObject({ email, username }),
  createCode: codeItem,
  updateCode: z.strictObject({ used: z.boolean().optional(), note: note.optional(), collection: collection.optional() })
    .refine(d => d.used !== undefined || d.note !== undefined || d.collection !== undefined, 'Nothing to update'),
  importCodes: z.strictObject({ codes: z.array(codeItem).min(1, 'Nothing to import').max(1000, 'Import at most 1000 codes at a time') }),
  idParam: z.strictObject({ id }),
};

// Express middleware: validates req[where] and replaces it with the cleaned value.
function validate(schema, where = 'body') {
  return (req, res, next) => {
    const result = schema.safeParse(req[where] ?? {});
    if (!result.success) {
      const fields = {};
      for (const issue of result.error.issues) {
        const key = issue.path.join('.') || '_';
        if (!fields[key]) fields[key] = issue.message;
      }
      return res.status(400).json({ error: Object.values(fields)[0] || 'Invalid input', fields });
    }
    if (where === 'body') req.body = result.data;
    else req.valid = { ...(req.valid || {}), [where]: result.data };
    next();
  };
}

module.exports = { schemas, validate };
