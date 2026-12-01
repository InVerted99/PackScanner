'use strict';
const { z } = require('zod');

// Control characters, zero-width and bidi-override characters (used for spoofing) are stripped from free text.
const UNSAFE_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;

const username = z.string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(32, 'Username must be at most 32 characters')
  .regex(/^[a-zA-Z0-9_.-]+$/, 'Username can only use letters, numbers, dot, dash and underscore')
  .transform(s => s.toLowerCase());

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'p@ssw0rd', 'p@ssword',
  '1234567890', '12345678910', '0123456789', '1111111111', '0000000000', '123123123123', '1q2w3e4r5t',
  'qwertyuiop', 'qwerty1234', 'qwerty12345', 'qwerty123456', 'asdfghjkl1', 'zxcvbnm123', 'iloveyou12',
  'letmein123', 'welcome123', 'admin12345', 'administrator', 'abc1234567', 'abcdefghij', 'football12',
  'baseball12', 'superman12', 'dragon1234', 'monkey1234', 'sunshine12', 'princess12', 'trustno1234',
  'changeme123', 'packscanner', 'packscanner1', 'packscanner123',
]);

const newPassword = z.string()
  .min(10, 'Password must be at least 10 characters')
  .max(128, 'Password must be at most 128 characters')
  .refine(p => !COMMON_PASSWORDS.has(p.toLowerCase()), 'That password is too common. Choose another one.')
  .refine(p => new Set(p).size >= 4, 'Password needs more variety');

// Login only checks shape, so the rules above aren't revealed to someone guessing.
const anyPassword = z.string().min(1, 'Enter your password').max(128, 'Password is too long');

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

const createdAt = z.number().int()
  .refine(t => t >= Date.UTC(2020, 0, 1) && t <= Date.now() + 24 * 3600 * 1000, 'Invalid date');

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'Invalid id');

const codeItem = z.strictObject({
  code,
  note: note.optional(),
  used: z.boolean().optional(),
  createdAt: createdAt.optional(),
});

const schemas = {
  register: z.strictObject({ username, password: newPassword })
    .refine(d => !d.password.toLowerCase().includes(d.username), { message: 'Password must not contain your username', path: ['password'] }),
  login: z.strictObject({ username: z.string().trim().min(1, 'Enter your username').max(64).transform(s => s.toLowerCase()), password: anyPassword }),
  changePassword: z.strictObject({ currentPassword: anyPassword, newPassword }),
  deleteAccount: z.strictObject({ password: anyPassword }),
  createCode: codeItem,
  updateCode: z.strictObject({ used: z.boolean().optional(), note: note.optional() })
    .refine(d => d.used !== undefined || d.note !== undefined, 'Nothing to update'),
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
