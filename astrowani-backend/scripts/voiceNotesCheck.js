// Checks for voice-note transcripts and the admin list, against the live database.
//
//   node --env-file=.env scripts/voiceNotesCheck.js
//
// index.js is never booted: only the voice-note routes are mounted on a bare Express
// app on a free port. One sweep runs for real, so up to 5 of the newest voice notes
// get their transcripts (what production would do anyway). No transcript text is
// printed.

if (typeof globalThis.WebSocket === 'undefined') {
  try { globalThis.WebSocket = require('ws'); } catch (_) { /* realtime is not used here */ }
}
const express = require('express');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const voice = require('../src/voiceNoteTranscripts');

const db = createClient(process.env.SUPABASE_URL || 'https://fxpoustnddrgumhwdcma.supabase.co', process.env.SUPABASE_SERVICE_ROLE_KEY);
let failed = 0;
const check = (name, ok, extra = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`);
};

(async () => {
  const base = (process.env.SUPABASE_URL || 'https://fxpoustnddrgumhwdcma.supabase.co').replace(/\/+$/, '');
  check('own storage address is allowed', voice.allowedAudioUrl(`${base}/storage/v1/object/public/app-images/voice-notes/a.mp4`));
  check('another site is refused', !voice.allowedAudioUrl('https://example.com/a.mp4'));
  check('a look-alike host is refused', !voice.allowedAudioUrl(`${base}.evil.com/storage/v1/object/public/a.mp4`));
  check('a path climbing out is refused', !voice.allowedAudioUrl(`${base}/storage/v1/object/public/../../x`));
  check('plain http is refused', !voice.allowedAudioUrl(base.replace('https:', 'http:') + '/storage/v1/object/public/a.mp4'));
  let refused = false;
  try { await voice.processNote({ id: 'x', audio_url: 'https://example.com/a.mp4' }); } catch (e) { refused = /not in our storage/.test(e.message); }
  check('the transcriber will not fetch another site', refused);

  const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
  const token = jwt.sign({ id: admin.id, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const customerToken = jwt.sign({ id: '00000000-0000-0000-0000-000000000000', role: 'customer' }, process.env.JWT_SECRET, { expiresIn: '10m' });

  const app = express();
  voice.register(app);
  const server = app.listen(0);
  const url = `http://127.0.0.1:${server.address().port}/api/admin/voice-notes`;
  const get = async (q = '', t = token) => {
    const r = await fetch(url + q, { headers: t ? { Authorization: `Bearer ${t}` } : {} });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  try {
    check('no token is refused', (await get('', null)).status === 401);
    check('a customer token is refused', (await get('', customerToken)).status === 403);

    const { count } = await db.from('voice_notes').select('id', { count: 'exact', head: true });
    const first = await get();
    check('admin gets the list', first.status === 200 && first.body.success, `status ${first.status}`);
    check('total matches the table', first.body.total === count, `${first.body.total} vs ${count}`);
    check('first page holds 50, newest first', first.body.data.length === Math.min(50, count)
      && first.body.data.every((n, i, a) => i === 0 || a[i - 1].createdAt >= n.createdAt));
    check('a next page is offered', count <= 50 ? first.body.nextOffset === null : first.body.nextOffset === 50);
    check('every note has a playable address', first.body.data.every((n) => n.audioUrl));
    check('the astrologer picker covers every note',
      first.body.astrologers.reduce((s, a) => s + a.count, 0) === count, `${first.body.astrologers.length} astrologers`);

    const second = await get('?offset=50');
    check('page two does not repeat page one', second.body.data.every((n) => !first.body.data.some((m) => m.id === n.id)));

    const busiest = [...first.body.astrologers].sort((a, b) => b.count - a.count)[0];
    const one = await get(`?astrologerId=${busiest.id}`);
    check('astrologer filter returns only theirs', one.body.data.length > 0 && one.body.data.every((n) => n.astrologer.id === busiest.id)
      && one.body.total === busiest.count, `${one.body.total} of ${busiest.count}`);
    check('a bad astrologer id is ignored, not an error', (await get('?astrologerId=1)or(1')).status === 200);
    const nobody = await get('?customer=zzzz-no-such-customer-zzzz');
    check('an unknown customer gives an empty list', nobody.status === 200 && nobody.body.data.length === 0);

    // One real sweep.
    const before = first.body.summary.transcribed;
    const ran = await voice.sweep();
    console.log(`     sweep: ${ran.transcribed} transcribed, ${ran.failed} failed`);
    check('the sweep transcribed notes', ran.transcribed > 0 && ran.failed === 0);
    const after = await get();
    check('the summary counts them', after.body.summary.transcribed === before + ran.transcribed,
      `${before} -> ${after.body.summary.transcribed}`);
    const done = after.body.data.filter((n) => n.status === 'transcribed');
    check('transcribed notes carry text', done.length >= ran.transcribed && done.every((n) => n.transcript && n.transcript.length > 0));
    const again = await voice.sweep();
    const { data: claims } = await db.from('voice_notes').select('transcribe_attempts').not('transcribed_at', 'is', null);
    check('a done note is never taken again', claims.every((c) => c.transcribe_attempts === 1), `next sweep did ${again.transcribed}`);

    const flaggedList = await get('?flagged=true');
    check('flagged filter returns only flagged notes', flaggedList.body.data.every((n) => n.flagged)
      && flaggedList.body.total === after.body.summary.flagged);
    if (after.body.summary.flagged) {
      const { data: flags } = await db.from('session_flags').select('message_id').eq('source', 'voice_note');
      check('each flagged note has exactly one flag row', flags.length === after.body.summary.flagged
        && new Set(flags.map((f) => f.message_id)).size === flags.length);
    }
  } finally {
    server.close();
  }
  console.log(failed ? `\n${failed} FAILED` : '\nall passed');
  process.exitCode = failed ? 1 : 0;
})();
