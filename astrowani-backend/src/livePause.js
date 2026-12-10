// astrowani-backend/src/livePause.js
//
// A live astrologer can accept a chat, call or video consultation. Accepting PAUSES the
// broadcast and ending the consultation RESUMES it. The stream itself (WebRTC mesh) lives
// on the astrologer's phone, which stops and restarts its camera; this module keeps the
// server's record and tells the viewers, who stay in the room behind a "back soon" overlay.
//
// Both functions never throw: a failure here must never fail an accept or a session end.
// If sql/live_pause.sql has not been applied the flag cannot be stored, but the socket
// events still go out, so viewers see the overlay either way.

function isMissingColumn(err) {
  if (!err) return false;
  return err.code === '42703' || err.code === 'PGRST204' || /is_paused|paused_at|pause_reason/.test(err.message || '');
}

async function activeLiveFor(supabase, astrologerId) {
  const { data, error } = await supabase
    .from('live_sessions').select('id, is_paused')
    .eq('astrologer_id', astrologerId).eq('is_active', true)
    .order('started_at', { ascending: false }).limit(1);
  if (error && isMissingColumn(error)) {
    const { data: plain } = await supabase
      .from('live_sessions').select('id')
      .eq('astrologer_id', astrologerId).eq('is_active', true)
      .order('started_at', { ascending: false }).limit(1);
    return plain && plain[0] ? { id: plain[0].id, is_paused: null } : null;
  }
  if (error) throw error;
  return data && data[0] ? data[0] : null;
}

// kind: 'chat' | 'audio' | 'video'. Returns the paused live session id, or null.
async function pauseForConsultation(supabase, io, astrologerId, kind) {
  try {
    if (!astrologerId) return null;
    const live = await activeLiveFor(supabase, astrologerId);
    if (!live) return null;
    const { error } = await supabase.from('live_sessions')
      .update({ is_paused: true, paused_at: new Date().toISOString(), pause_reason: kind || 'chat' })
      .eq('id', live.id).eq('is_active', true);
    if (error && !isMissingColumn(error)) console.error('[livePause] pause write failed:', error.message);
    if (io) io.to('live_' + live.id).emit('live_paused', { sessionId: live.id, kind: kind || 'chat' });
    return live.id;
  } catch (e) {
    console.error('[livePause] pause failed:', e.message);
    return null;
  }
}

// Call only once the astrologer is free again. Returns the resumed live session id, or null.
async function resumeIfPaused(supabase, io, astrologerId) {
  try {
    if (!astrologerId) return null;
    const live = await activeLiveFor(supabase, astrologerId);
    if (!live || live.is_paused === false) return null;
    const { error } = await supabase.from('live_sessions')
      .update({ is_paused: false, paused_at: null, pause_reason: null })
      .eq('id', live.id).eq('is_active', true);
    if (error && !isMissingColumn(error)) console.error('[livePause] resume write failed:', error.message);
    if (io) io.to('live_' + live.id).emit('live_resumed', { sessionId: live.id });
    return live.id;
  } catch (e) {
    console.error('[livePause] resume failed:', e.message);
    return null;
  }
}

// After a consultation ends. The prompt resume comes from the host's screen (socket
// 'live_resume') once its camera is back; resuming here at once would lift the viewers'
// overlay onto a black picture. This is the backstop for a host whose screen never says
// so, and it re-checks first: a consultation accepted meanwhile keeps the stream paused.
const RESUME_FALLBACK_MS = 30 * 1000;
function scheduleResumeFallback(supabase, io, astrologerId) {
  if (!astrologerId) return;
  const t = setTimeout(async () => {
    try {
      // Every session end lands here; most astrologers are not live, so check that first.
      const live = await activeLiveFor(supabase, astrologerId);
      if (!live || live.is_paused === false) return;
      const { checkAstrologerBusy } = require('./busyStatus');
      const busy = await checkAstrologerBusy(supabase, astrologerId, { liveIsBusy: false, ignoreAdminBusy: true });
      if (!busy.busy) await resumeIfPaused(supabase, io, astrologerId);
    } catch (e) {
      console.error('[livePause] resume fallback failed:', e.message);
    }
  }, RESUME_FALLBACK_MS);
  if (t.unref) t.unref();
}

// For a viewer joining mid-pause: is this stream paused right now?
async function isPaused(supabase, liveSessionId) {
  try {
    const { data, error } = await supabase
      .from('live_sessions').select('is_paused, pause_reason').eq('id', liveSessionId).maybeSingle();
    if (error || !data) return null;
    return data.is_paused === true ? { kind: data.pause_reason || 'chat' } : null;
  } catch (_) {
    return null;
  }
}

module.exports = { pauseForConsultation, resumeIfPaused, scheduleResumeFallback, isPaused };
