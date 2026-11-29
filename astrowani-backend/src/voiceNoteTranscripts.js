// Voice notes: transcripts, contact-sharing flags and the admin list.
//
// An astrologer can send a voice note with no live chat or call, so it is a way to
// pass a phone number that nothing used to check. Every note is now transcribed with
// the same Gemini setup as call recordings and run through the same detector; a hit
// becomes a session_flags row with source 'voice_note'.
//
// The background sweep runs only where ENABLE_SESSION_MANAGER is 'true' (the real
// production process), so a developer machine never transcribes on its own.
// VOICE_NOTE_TRANSCRIBE=off stops it without a deploy.

const { createClient } = require('@supabase/supabase-js');
const { analyze } = require('./contactLeakDetector');
const { transcribe, flaggedSentences } = require('./callRecordingRoutes');
const { isUuid, quoteLikePattern } = require('./pgrstFilter');

const db = createClient(
  process.env.SUPABASE_URL || 'https://fxpoustnddrgumhwdcma.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY,
);

const SWEEP_EVERY_MS = 2 * 60 * 1000;
const PER_SWEEP = 5;
const MAX_ATTEMPTS = 3;
const MAX_BYTES = 10 * 1024 * 1024;
const PAGE = 50;

/** Only our own storage. audio_url is supplied by the app, so the server must not fetch anything else. */
function allowedAudioUrl(url) {
  const base = (process.env.SUPABASE_URL || 'https://fxpoustnddrgumhwdcma.supabase.co').replace(/\/+$/, '');
  return typeof url === 'string' && url.startsWith(`${base}/storage/v1/object/public/`) && !url.includes('..');
}

async function download(url) {
  if (!allowedAudioUrl(url)) throw new Error('audio is not in our storage');
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`audio download ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error('audio is empty');
  if (buffer.length > MAX_BYTES) throw new Error('audio too large');
  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  return { buffer, mime: type.startsWith('audio/') ? type : 'audio/mp4' };
}

/** Transcribe one note, store the result, and flag it if it shares contact details. */
async function processNote(note) {
  const { buffer, mime } = await download(note.audio_url);
  const { text, model } = await transcribe(buffer, mime);
  const result = analyze(text);
  const { error } = await db.from('voice_notes').update({
    transcript: text,
    transcript_model: model,
    transcribed_at: new Date().toISOString(),
    flagged: !!result.flagged,
    transcribe_error: null,
  }).eq('id', note.id);
  if (error) throw error;

  if (result.flagged) {
    // One flag per note, even if a note is ever transcribed twice.
    const { data: existing } = await db.from('session_flags').select('id')
      .eq('source', 'voice_note').eq('message_id', String(note.id)).limit(1);
    if (!existing || !existing.length) {
      const { error: flagError } = await db.from('session_flags').insert([{
        source: 'voice_note',
        session_id: null,
        message_id: String(note.id),
        sender_role: 'astrologer',
        astrologer_id: note.astrologer_id,
        customer_id: note.customer_id,
        severity: result.severity,
        kinds: result.kinds,
        excerpt: (flaggedSentences(text) || text).slice(0, 500),
      }]);
      if (flagError) console.error('[voice-notes] flag insert failed:', flagError.message);
    }
  }
  return { flagged: !!result.flagged };
}

let sweeping = false;

/** Transcribe a few waiting notes, newest first. Safe to call often. */
async function sweep() {
  if (sweeping) return { skipped: true };
  sweeping = true; // set before the first await, so two ticks cannot both pass
  const done = { transcribed: 0, failed: 0 };
  try {
    const { data: waiting, error } = await db.from('voice_notes')
      .select('id, astrologer_id, customer_id, audio_url, transcribe_attempts')
      .is('transcribed_at', null).lt('transcribe_attempts', MAX_ATTEMPTS)
      .order('created_at', { ascending: false }).limit(PER_SWEEP);
    if (error) throw error;
    for (const note of waiting || []) {
      // Claim it: only one process may take this attempt.
      const { data: claimed } = await db.from('voice_notes')
        .update({ transcribe_attempts: note.transcribe_attempts + 1 })
        .eq('id', note.id).eq('transcribe_attempts', note.transcribe_attempts).is('transcribed_at', null)
        .select('id');
      if (!claimed || !claimed.length) continue;
      try {
        await processNote(note);
        done.transcribed += 1;
      } catch (e) {
        done.failed += 1;
        await db.from('voice_notes').update({ transcribe_error: String(e.message || e).slice(0, 300) }).eq('id', note.id);
      }
    }
  } catch (e) {
    console.error('[voice-notes] sweep failed:', e.message);
  } finally {
    sweeping = false;
  }
  return done;
}

function start() {
  if (process.env.ENABLE_SESSION_MANAGER !== 'true' || process.env.VOICE_NOTE_TRANSCRIBE === 'off') return;
  const timer = setInterval(sweep, SWEEP_EVERY_MS);
  if (timer.unref) timer.unref();
  setTimeout(sweep, 60 * 1000).unref?.();
}

const name = (a) => `${a?.first_name || ''} ${a?.last_name || ''}`.trim() || 'Astrologer';

function register(app) {
  const { requireAdmin } = require('./adminRoutes');

  app.get('/api/admin/voice-notes', requireAdmin, async (req, res) => {
    try {
      const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
      const astrologerId = isUuid(req.query.astrologerId) ? String(req.query.astrologerId) : null;
      const flaggedOnly = req.query.flagged === 'true';
      const term = String(req.query.customer || '').trim().slice(0, 60);
      const when = (v) => (Number.isNaN(Date.parse(String(v || ''))) ? null : new Date(String(v)).toISOString());
      const from = when(req.query.from);
      const to = when(req.query.to);

      let customerIds = null;
      if (term) {
        const like = quoteLikePattern(term);
        const { data, error } = await db.from('customers').select('id').or(`name.ilike.${like},mobile.ilike.${like}`).limit(100);
        if (error) throw error;
        customerIds = (data || []).map((c) => c.id).filter(isUuid);
        if (!customerIds.length) {
          return res.json({ success: true, data: [], total: 0, summary: null, astrologers: [], nextOffset: null });
        }
      }

      let query = db.from('voice_notes')
        .select('id, astrologer_id, customer_id, audio_url, duration_seconds, created_at, listened_at, transcript, transcribed_at, flagged, transcribe_error, transcribe_attempts, astrologers(first_name, last_name, phone_number), customers(name, mobile)', { count: 'exact' })
        .order('created_at', { ascending: false }).order('id', { ascending: true })
        .range(offset, offset + PAGE - 1);
      if (astrologerId) query = query.eq('astrologer_id', astrologerId);
      if (flaggedOnly) query = query.eq('flagged', true);
      if (customerIds) query = query.in('customer_id', customerIds);
      if (from) query = query.gte('created_at', from);
      if (to) query = query.lt('created_at', to);
      const { data, error, count } = await query;
      if (error) throw error;

      // The astrologer picker and the totals cover every note, whatever is filtered.
      const all = [];
      for (let at = 0; at < 20000; at += 1000) {
        const { data: page, error: e } = await db.from('voice_notes')
          .select('astrologer_id, flagged, transcribed_at, transcribe_attempts').range(at, at + 999);
        if (e) throw e;
        all.push(...(page || []));
        if (!page || page.length < 1000) break;
      }
      const perAstrologer = new Map();
      for (const n of all) perAstrologer.set(n.astrologer_id, (perAstrologer.get(n.astrologer_id) || 0) + 1);
      const ids = [...perAstrologer.keys()].filter(isUuid);
      const { data: people } = ids.length
        ? await db.from('astrologers').select('id, first_name, last_name').in('id', ids)
        : { data: [] };

      return res.json({
        success: true,
        data: (data || []).map((n) => ({
          id: n.id,
          createdAt: n.created_at,
          durationSeconds: n.duration_seconds,
          listenedAt: n.listened_at,
          audioUrl: allowedAudioUrl(n.audio_url) ? n.audio_url : null,
          transcript: n.transcript,
          flagged: n.flagged,
          status: n.transcribed_at ? 'transcribed'
            : n.transcribe_attempts >= MAX_ATTEMPTS ? 'failed' : 'waiting',
          error: n.transcribed_at ? null : n.transcribe_error,
          astrologer: { id: n.astrologer_id, name: name(n.astrologers), phone: n.astrologers?.phone_number || null },
          customer: { id: n.customer_id, name: n.customers?.name || 'Customer', mobile: n.customers?.mobile || null },
        })),
        total: count || 0,
        summary: {
          all: all.length,
          transcribed: all.filter((n) => n.transcribed_at).length,
          flagged: all.filter((n) => n.flagged).length,
          waiting: all.filter((n) => !n.transcribed_at && n.transcribe_attempts < MAX_ATTEMPTS).length,
          failed: all.filter((n) => !n.transcribed_at && n.transcribe_attempts >= MAX_ATTEMPTS).length,
        },
        astrologers: (people || [])
          .map((a) => ({ id: a.id, name: name(a), count: perAstrologer.get(a.id) || 0 }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        nextOffset: offset + PAGE < (count || 0) ? offset + PAGE : null,
      });
    } catch (e) {
      console.error('[voice-notes] list failed:', e.message);
      return res.status(500).json({ success: false, message: 'Could not load voice notes' });
    }
  });
}

module.exports = { register, start, sweep, processNote, allowedAudioUrl };
