'use strict';
/**
 * Astrowani never uses the em dash in anything a reader sees. This removes
 * them from text or HTML the same way the website cleanup did (2026-12-04):
 *
 *   one spaced dash in a sentence   "the chart: its planets"
 *   a pair in one sentence          "something, a date or a move, matters"
 *   a dash opening a line           ": talk to an astrologer"
 *   a dash ending a line            "browse by service:"
 *   a dash alone as an empty value  ">…<"
 *   an unspaced dash                "word, word"
 *
 * A "sentence" here is a run that holds no full stop, markup bracket, quote
 * or newline, so a pair is only treated as a pair when both dashes sit in
 * the same clause. Safe on HTML: it never touches anything inside a tag
 * except attribute text, where the same rules read correctly.
 */
const DASH = '—';
const SEG = /[^.!?।<>"`\n]+|[.!?।<>"`\n]/g;
const SPACED = new RegExp(`[ \\t]+${DASH}[ \\t]+`, 'g');
const LEADING = new RegExp(`^[ \\t]*${DASH}[ \\t]+`);
const TRAILING = new RegExp(`[ \\t]+${DASH}(?=[ \\t]*\\r?$)`);

function fixSegment(seg) {
  if (!seg.includes(DASH)) return seg;
  let s = seg.replace(LEADING, ': ').replace(TRAILING, ':');
  const n = (s.match(SPACED) || []).length;
  if (n) s = s.replace(SPACED, n === 2 ? ', ' : ': ');
  return s.split(DASH).join(', ');
}

function noEmDash(text) {
  if (typeof text !== 'string' || !text.includes(DASH)) return text;
  const s = text.split(`>${DASH}<`).join('>…<');
  return (s.match(SEG) || []).map(fixSegment).join('');
}

/** Applies noEmDash to every string value of a plain object (one level). */
function noEmDashFields(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [...obj] : { ...obj };
  for (const k of Object.keys(out)) if (typeof out[k] === 'string') out[k] = noEmDash(out[k]);
  return out;
}

module.exports = { noEmDash, noEmDashFields, DASH };
