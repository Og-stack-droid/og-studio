'use strict';
// Checks what comes in. A handler only uses fields it has validated here, so extra fields a visitor sneaks in (role, points, price...) are ignored.
const { err } = require('./http');

const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029\u202A-\u202E\u2066-\u2069]/; // incl. bidi overrides
const bad = (label, msg) => err(422, 'validation', `${label} ${msg}`, { field: label });

function str(
  v,
  {
    min = 0,
    max = 255,
    multiline = false,
    label = 'Field',
    optional = false,
    pattern,
    patternMsg,
    markup = false,
  } = {}
) {
  if (v === undefined || v === null) {
    if (optional) return '';
    throw bad(label, 'is required');
  }
  if (typeof v !== 'string') throw bad(label, 'must be text');
  if (v.length > max * 4 + 64) throw bad(label, 'is too long');
  let s = v.normalize('NFC');
  if (!multiline) s = s.replace(/[\r\n\t]+/g, ' ');
  else s = s.replace(/\r\n?/g, '\n');
  s = s.trim();
  if (s === '' && optional) return '';
  if (CTRL.test(s)) throw bad(label, 'contains invalid characters');
  // No HTML/script markup anywhere in user-supplied text (defence in depth: output is also always escaped)
  if (!markup && /[<>\u00AB\u00BB\uFF1C\uFF1E]/.test(s))
    throw bad(label, 'cannot contain < or > characters');
  if (s.length < min)
    throw bad(label, min === 1 ? 'is required' : `must be at least ${min} characters`);
  if (s.length > max) throw bad(label, `must be at most ${max} characters`);
  if (pattern && s && !pattern.test(s)) throw bad(label, patternMsg || 'is not valid');
  return s;
}

// Person names: letters (any language), marks, digits, space . , ' - only. No symbols, markup, links or code.
const NAME = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .,'\u2019-]*$/u;
function name(v, { min = 2, max = 60, label = 'Name' } = {}) {
  const s = str(v, { min, max, label });
  if (/\p{M}{4,}/u.test(s)) throw bad(label, 'contains too many stacked accents');
  if (!NAME.test(s)) throw bad(label, "can only contain letters, numbers, spaces and . , ' -");
  if (/(https?|ftp|www)|\.(com|net|org|ng|io|co)\b/i.test(s))
    throw bad(label, 'cannot contain web addresses');
  return s;
}
const EMAIL =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
function email(v, label = 'Email') {
  const s = str(v, { min: 3, max: 254, label }).toLowerCase();
  if (!EMAIL.test(s) || s.includes('..') || s.startsWith('.') || s.split('@')[0].endsWith('.'))
    throw bad(label, 'is not a valid email address');
  return s;
}
function int(v, { min = 0, max = 2 ** 31, label = 'Number', optional = false, def = 0 } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return def;
    throw bad(label, 'is required');
  }
  let n = v;
  if (typeof v === 'string') {
    if (!/^-?\d{1,15}$/.test(v)) throw bad(label, 'must be a whole number');
    n = Number(v);
  }
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) throw bad(label, 'must be a whole number');
  if (n < min || n > max) throw bad(label, `must be between ${min} and ${max}`);
  return n;
}
function bool(v, def = false) {
  if (v === undefined || v === null) return def;
  if (v === true || v === 1 || v === '1' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'false') return false;
  throw bad('Flag', 'must be true or false');
}
function oneOf(v, list, label = 'Option', def) {
  if ((v === undefined || v === null || v === '') && def !== undefined) return def;
  if (typeof v !== 'string' || !list.includes(v))
    throw bad(label, `must be one of: ${list.join(', ')}`);
  return v;
}
function arr(v, { max = 20, label = 'List', optional = true } = {}) {
  if (v === undefined || v === null) {
    if (optional) return [];
    throw bad(label, 'is required');
  }
  if (!Array.isArray(v)) throw bad(label, 'must be a list');
  if (v.length > max) throw bad(label, `can have at most ${max} items`);
  return v;
}
const IMG = /^\/(?:uploads|assets\/products)\/[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
function imgPath(v, label = 'Image') {
  const s = str(v, { min: 1, max: 140, label });
  if (!IMG.test(s) || s.includes('..')) throw bad(label, 'is not a valid image path');
  return s;
}
function slugify(s) {
  return (
    String(s)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'item'
  );
}
const PHONE = /^[0-9+()\-\s]{7,20}$/;
const phone = (v, label = 'Phone', optional = false) =>
  str(v, {
    min: optional ? 0 : 7,
    max: 20,
    label,
    optional,
    pattern: PHONE,
    patternMsg: 'is not a valid phone number',
  });
const ts = (v, label = 'Date') =>
  v === undefined || v === null || v === '' ? 0 : int(v, { min: 0, max: 4102444800000, label });

module.exports = { name, str, email, int, bool, oneOf, arr, imgPath, slugify, phone, ts, bad };
