// Mixes the two sides of a recorded call into one WAV, in the browser.
//
// Each file holds one person's microphone. They are lined up by when each recording started.
// One limit comes from the recorder: nothing is written while a person is muted, so their file
// is shorter than the call and everything after the mute sits earlier than it was said. The
// caller is told which side that happened to.

const RATE = 16000;          // speech; keeps a long call's WAV small
const SHORT_BY_SECONDS = 5;  // a file this much shorter than its recording time is reported

function wav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

/**
 * @param {{role:string, startedAt:string, durationMs:number, data:ArrayBuffer}[]} files
 * @returns {Promise<{blob:Blob, seconds:number, shortSides:string[]}>}
 */
export async function mixSides(files) {
  const decoder = new OfflineAudioContext(1, 1, RATE); // decodeAudioData resamples to RATE
  const decoded = await Promise.all(files.map(async (f) => ({ ...f, audio: await decoder.decodeAudioData(f.data) })));

  const first = Math.min(...decoded.map((f) => Date.parse(f.startedAt) || 0));
  const placed = decoded.map((f) => ({ ...f, offset: Math.max(0, ((Date.parse(f.startedAt) || first) - first) / 1000) }));
  const seconds = Math.max(...placed.map((f) => f.offset + f.audio.duration));

  const mix = new OfflineAudioContext(1, Math.ceil(seconds * RATE), RATE);
  for (const f of placed) {
    const source = mix.createBufferSource();
    source.buffer = f.audio;
    source.connect(mix.destination);
    source.start(f.offset);
  }
  const out = await mix.startRendering();
  return {
    blob: wav(out.getChannelData(0), RATE),
    seconds,
    shortSides: placed
      .filter((f) => f.durationMs && f.durationMs / 1000 - f.audio.duration > SHORT_BY_SECONDS)
      .map((f) => f.role),
  };
}
