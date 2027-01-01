#!/usr/bin/env node
// scripts/freeChatEval.js - replay real free-chat transcripts through candidate models.
//
//   node scripts/freeChatEval.js --in <transcripts.md> --out <dir> --models claude:haiku,claude:sonnet
//
// Model specs:
//   claude:<alias>   the local `claude -p` CLI (Claude Code login; no API key needed)
//   gemini:<model>   Gemini REST; uses every GEMINI_API_KEY* set (D:/secrets/gemini.env), round-robin
//   gateway:<id>     Vercel AI Gateway (e.g. gateway:google/gemini-3.6-flash), needs AI_GATEWAY_API_KEY
//   lmstudio:<id>    a model served by LM Studio on this machine (OpenAI-compatible,
//                    LMSTUDIO_URL, default http://localhost:1234/v1); "lmstudio:auto" = the loaded one
//   openrouter:<id>  OpenRouter (e.g. openrouter:meta/muse-ember-1.1:free), needs OPENROUTER_API_KEY;
//                    load it with node --env-file=D:/secrets/openrouter.env
//
// The input is the markdown export of free_bot_chat_messages ("### Example ..." headings,
// one ```text block per chat, lines "[HH:MM:SS] CUSTOMER: ..." / "BOT: ...").
// It holds real customers' messages and the repo is public: --out must be outside the repo or
// in a git-ignored folder (astrowani-backend/eval-reports/ is ignored for this).
//
// How a chat is replayed: the customer's real messages arrive at their real times. The
// candidate writes its OWN replies, one at a time, like the app does after the batching
// fix: a reply starts 1.5s after the customer's last message, takes REPLY_SECONDS, and
// anything the customer sends meanwhile is answered together in the next reply. The
// customer's later messages were reactions to the OLD bot, so some will not follow on;
// judge how each model handles that, not whether the customer "agreed".
//
// Every reply's system prompt comes from src/freeChatDirector.js, the code production uses.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const director = require('../src/freeChatDirector');

const DEBOUNCE_SECONDS = 1.5;
const REPLY_SECONDS = 7; // model time + the "typing…" the app shows
// The app's follow-up to a silent customer (utils/freeChatQueue.js IDLE_MS, MAX_FOLLOW_UPS).
const IDLE_SECONDS = 25;
const MAX_FOLLOW_UPS = 3;
const PERSONA = { personaName: 'Astro Rishiraj', personaGender: 'male' };

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
}

const toSec = (hms) => { const [h, m, s] = hms.split(':').map(Number); return h * 3600 + m * 60 + s; };

function parseTranscripts(md) {
  const chats = [];
  const re = /### (Example \d+[^\n]*)\n+```text\n([\s\S]*?)```/g;
  let section = '';
  const sections = [...md.matchAll(/^## (.+)$/gm)].map((m) => ({ at: m.index, name: m[1] }));
  let m;
  while ((m = re.exec(md))) {
    section = (sections.filter((s) => s.at < m.index).pop() || {}).name || '';
    const lines = [];
    for (const raw of m[2].split('\n')) {
      const l = raw.match(/^\[(\d\d:\d\d:\d\d)\] (CUSTOMER|BOT): (.*)$/);
      if (l) lines.push({ t: toSec(l[1]), who: l[2] === 'CUSTOMER' ? 'me' : 'bot', text: l[3] });
      else if (lines.length && raw.trim()) lines[lines.length - 1].text += `\n${raw}`;
      else if (lines.length && !raw.trim()) lines[lines.length - 1].text += '\n';
    }
    lines.forEach((x) => { x.text = x.text.trim(); });
    // The customer's name, from the old bot's greeting ("Namaste Neha ji"), so the candidate
    // knows it the way production does from the profile.
    const named = lines.find((x) => x.who === 'bot' && /Namaste ([A-Z][a-z]+)/.test(x.text));
    chats.push({
      id: `${section.split(' ')[0]}-${m[1].match(/Example (\d+)/)[1]}`,
      title: `${section} / ${m[1]}`,
      name: named ? named.text.match(/Namaste ([A-Z][a-z]+)/)[1] : null,
      lines,
    });
  }
  return chats;
}

// ── providers ────────────────────────────────────────────────────────────────
function asTranscript(history) {
  return history.map((h) => `${h.sender === 'me' ? 'Customer' : PERSONA.personaName}: ${h.message}`).join('\n');
}
function userPrompt(history, opening, quietSeconds = 0) {
  if (quietSeconds > 0) return `The chat so far, oldest first:\n\n${asTranscript(history)}\n\n[No message from the customer for about ${quietSeconds} seconds.]\n\nWrite ${PERSONA.personaName}'s next message. Output only the message text, nothing else.`;
  if (opening) return `[The customer has just opened the free chat and has not typed yet.]\n\nWrite ${PERSONA.personaName}'s first message. Output only the message text.`;
  return `The chat so far, oldest first:\n\n${asTranscript(history)}\n\nWrite ${PERSONA.personaName}'s next message. Output only the message text, nothing else.`;
}

function runClaude(alias, system, prompt) {
  return new Promise((resolve) => {
    const file = path.join(os.tmpdir(), `fce-${process.pid}-${Math.random().toString(36).slice(2)}.txt`);
    fs.writeFileSync(file, system);
    const started = Date.now();
    // Run from the temp dir with no settings, tools or MCP, so no project CLAUDE.md,
    // memory or tool use leaks into the reply.
    const p = spawn('claude', ['-p', '--model', alias, '--system-prompt-file', file, '--tools', '', '--strict-mcp-config',
      '--setting-sources', '', '--no-session-persistence', '--output-format', 'json'], { cwd: os.tmpdir() });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', () => {
      fs.rmSync(file, { force: true });
      try {
        const j = JSON.parse(out);
        resolve({ text: String(j.result || '').trim(), ms: j.duration_api_ms || Date.now() - started, cost: j.total_cost_usd || 0, error: j.is_error ? j.result : null });
      } catch (_) {
        resolve({ text: '', ms: Date.now() - started, cost: 0, error: (err || out).slice(0, 300) });
      }
    });
    p.stdin.end(prompt);
  });
}

// Every GEMINI_API_KEY* in the environment, walked round-robin like production does.
// A key with no credit or an invalid key (402/401/403, or 400 "API key") is dropped for
// the rest of the run; a busy key (429/503) hands the call to the next one, and only when
// every live key was busy in a row does it wait (Google's retryDelay, capped at 70s).
const geminiKeys = Object.keys(process.env).filter((k) => /^GEMINI_API_KEY/.test(k) && process.env[k]).sort();
const deadKeys = new Set();
let keyCursor = 0;
function nextGeminiKey() {
  const live = geminiKeys.filter((k) => !deadKeys.has(k));
  if (!live.length) return null;
  return live[keyCursor++ % live.length];
}

async function runGemini(model, system, prompt) {
  if (!geminiKeys.length) return { text: '', ms: 0, cost: 0, error: 'no GEMINI_API_KEY* is set' };
  const started = Date.now();
  // As in production (src/freeChatAi.js): Gemma on the Gemini API does not accept
  // systemInstruction, so the instructions lead the user turn; Gemini 3+/Gemma 4 get
  // thinking "minimal", dropped once if the model refuses the setting.
  const gemma = /^gemma/i.test(model);
  const thinking = /^gemini-[3-9]/i.test(model) || /^gemma-[4-9]/i.test(model) ? { thinkingLevel: 'minimal' } : null;
  const call = async (withThinking, keyName) => {
    const body = {
      contents: [{ role: 'user', parts: [{ text: gemma ? `${system}\n\n---\n\n${prompt}` : prompt }] }],
      generationConfig: { temperature: 0.8, maxOutputTokens: 2048, ...(withThinking && thinking ? { thinkingConfig: thinking } : {}) },
    };
    if (!gemma) body.systemInstruction = { parts: [{ text: system }] };
    // A dropped connection is retried a few times rather than ending the whole run.
    for (let n = 0; ; n++) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': process.env[keyName], 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { res, j: await res.json().catch(() => ({})) };
      } catch (e) {
        if (n >= 3) return { res: { ok: false, status: 0 }, j: { error: { message: `network: ${e.cause?.code || e.message}` } } };
        await new Promise((r) => setTimeout(r, 3000 * (n + 1)));
      }
    }
  };
  let res = { ok: false, status: 0 }; let j = {}; let busyInARow = 0; let useThinking = true;
  for (let attempt = 0; attempt < 40; attempt++) {
    const key = nextGeminiKey();
    if (!key) { j = { error: { message: 'every Gemini key is out of credit or invalid' } }; break; }
    ({ res, j } = await call(useThinking, key));
    const raw = JSON.stringify(j);
    if (!res.ok && res.status === 400 && useThinking && thinking && /thinking/i.test(raw)) { useThinking = false; attempt--; continue; }
    if ([401, 402, 403].includes(res.status) || (res.status === 400 && /api key/i.test(raw))) {
      if (!deadKeys.has(key)) { deadKeys.add(key); console.error(`[gemini] dropping ${key}: HTTP ${res.status}`); }
      continue;
    }
    if (res.status === 429 || res.status === 503) {
      busyInARow++;
      const liveCount = geminiKeys.length - deadKeys.size;
      if (busyInARow >= liveCount) {
        busyInARow = 0;
        const delay = (j.error?.details || []).find((d) => d.retryDelay)?.retryDelay;
        const secs = Math.min(70, (parseFloat(delay) || 15) + 2);
        await new Promise((r) => setTimeout(r, secs * 1000));
      }
      continue;
    }
    break;
  }
  const text = (j.candidates?.[0]?.content?.parts || []).filter((x) => !x.thought).map((x) => x.text || '').join('').trim();
  return { text, ms: Date.now() - started, cost: 0, error: res.ok ? (text ? null : 'empty reply') : JSON.stringify(j.error || j).slice(0, 1200) };
}

async function runLmStudio(model, system, prompt) {
  const base = process.env.LMSTUDIO_URL || 'http://localhost:1234/v1';
  const started = Date.now();
  try {
    let id = model;
    if (id === 'auto') {
      const m = await (await fetch(`${base}/models`)).json();
      id = (m.data || []).map((x) => x.id).find((x) => !/embed/i.test(x));
      if (!id) return { text: '', ms: 0, cost: 0, error: 'no model loaded in LM Studio' };
    }
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: id, temperature: 0.8, max_tokens: 4096, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] }),
    });
    const j = await res.json();
    // Reasoning models put their thinking in <think>…</think> or a separate field; only the answer counts.
    const text = String(j.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    return { text, ms: Date.now() - started, cost: 0, error: res.ok ? (text ? null : 'empty reply') : JSON.stringify(j.error || j).slice(0, 300) };
  } catch (e) {
    return { text: '', ms: Date.now() - started, cost: 0, error: `LM Studio not reachable at ${base}: ${e.cause?.code || e.message}` };
  }
}

async function runGateway(model, system, prompt) {
  const started = Date.now();
  const res = await fetch('https://ai-gateway.vercel.sh/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.AI_GATEWAY_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, temperature: 0.8, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] }),
  });
  const j = await res.json();
  return { text: String(j.choices?.[0]?.message?.content || '').trim(), ms: Date.now() - started, cost: Number(j.usage?.cost || 0), error: res.ok ? null : JSON.stringify(j.error || j).slice(0, 300) };
}

// Free OpenRouter models are rate-limited per minute and per day. A per-minute 429 is
// waited out (Retry-After / X-RateLimit-Reset, capped at 70s); a daily cap is reported, not retried.
async function runOpenRouter(model, system, prompt) {
  if (!process.env.OPENROUTER_API_KEY) return { text: '', ms: 0, cost: 0, error: 'OPENROUTER_API_KEY not set' };
  const started = Date.now();
  const body = JSON.stringify({ model, temperature: 0.8, max_tokens: 4096, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] });
  let lastErr = '';
  for (let attempt = 0; attempt < 8; attempt++) {
    let res, j;
    try {
      res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
        body,
      });
      j = await res.json().catch(() => ({}));
    } catch (e) {
      lastErr = `network: ${e.cause?.code || e.message}`;
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      continue;
    }
    const errText = JSON.stringify(j.error || {}).slice(0, 1200);
    if (res.status === 429 || res.status === 502 || res.status === 503) {
      lastErr = `HTTP ${res.status} ${errText}`;
      if (/per-day|daily|free-models-per-day/i.test(errText)) break;
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      const after = Number(res.headers.get('retry-after'));
      let secs = after > 0 ? after : (reset > 0 ? Math.ceil((reset - Date.now()) / 1000) : 10 * (attempt + 1));
      secs = Math.min(70, Math.max(3, secs + 1));
      await new Promise((r) => setTimeout(r, secs * 1000));
      continue;
    }
    const text = String(j.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    return { text, ms: Date.now() - started, cost: Number(j.usage?.cost || 0), error: res.ok ? (text ? null : 'empty reply') : `HTTP ${res.status} ${errText}` };
  }
  return { text: '', ms: Date.now() - started, cost: 0, error: lastErr || 'gave up' };
}

function callModel(spec, system, prompt) {
  const [kind, ...rest] = spec.split(':');
  const id = rest.join(':');
  if (kind === 'claude') return runClaude(id, system, prompt);
  if (kind === 'gemini') return runGemini(id, system, prompt);
  if (kind === 'lmstudio') return runLmStudio(id, system, prompt);
  if (kind === 'gateway') return runGateway(id, system, prompt);
  if (kind === 'openrouter') return runOpenRouter(id, system, prompt);
  throw new Error(`unknown model spec ${spec}`);
}

// ── replay ───────────────────────────────────────────────────────────────────
async function replay(chat, spec) {
  const first = chat.lines[0];
  // The chat clock: the old greeting arrived ~3s after the screen opened.
  const t0 = first.t - 3;
  const customer = chat.lines.filter((l) => l.who === 'me').map((l) => ({ at: l.t - t0, text: l.text }));
  const history = [];
  const out = [];
  const profile = chat.name ? { name: chat.name } : null;
  const ask = async (atSec, opening, quietSeconds = 0) => {
    const { system, facts } = director.buildSystemPrompt({
      ...PERSONA, adminInstructions: director.DEFAULT_PERSONA_STYLE, customer: profile,
      secondsLeft: 300 - atSec, history: opening ? [] : history, language: 'en', quietSeconds,
    });
    const r = await callModel(spec, system, userPrompt(history, opening, quietSeconds));
    const shownAt = atSec + REPLY_SECONDS;
    out.push({ who: 'bot', at: shownAt, text: r.text || `[no reply: ${r.error}]`, ms: r.ms, cost: r.cost, stage: facts.stage, invitedBefore: facts.invited, error: r.error, followUp: quietSeconds > 0 });
    history.push({ sender: 'bot', message: r.text || '…' });
    return shownAt;
  };

  let now = 0;
  let next = 0; // index of the next customer message not yet in history
  // Greeting, unless the customer typed before the old greeting would have shown.
  if (first.who === 'bot') now = await ask(0, true);
  let followUps = 0;
  let followedUp = false;
  while (next < customer.length) {
    // The customer went quiet and came back later: the app would have followed up in
    // between. Only for real gaps (a later message exists), never after their last one,
    // since nobody knows whether they were still there.
    const quietAt = now + IDLE_SECONDS;
    if (now > 0 && !followedUp && followUps < MAX_FOLLOW_UPS && customer[next].at > quietAt && 300 - quietAt >= 40) {
      followedUp = true; followUps++;
      now = await ask(quietAt, false, IDLE_SECONDS);
      continue;
    }
    // Messages that have arrived by now go into history.
    if (customer[next].at > now) now = customer[next].at;
    // Debounce: keep taking messages that arrive within DEBOUNCE_SECONDS of the last one.
    let last = now;
    while (next < customer.length && customer[next].at <= Math.max(now, last + DEBOUNCE_SECONDS)) {
      history.push({ sender: 'me', message: customer[next].text });
      out.push({ who: 'me', at: customer[next].at, text: customer[next].text });
      last = Math.max(last, customer[next].at);
      next++;
    }
    followedUp = false;
    const callAt = last + DEBOUNCE_SECONDS;
    if (callAt >= 300) break;
    now = await ask(callAt, false);
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

// Signals worth a glance; the real judgement is reading the chats.
const PLACEMENT_RE = /\b(lagna|ascendant|ascendent|mahadasha|antardasha|navamsa|navamsh|d9|d10)\b|(scorpio|leo|virgo|simha|kanya|vrishabh|makar|meen|mesh)\s*(lagna|ascendant)|(shani|saturn|guru|jupiter|mangal|mars|shukra|venus|rahu|ketu|surya|sun|moon|chandra)\s+(aapke|tumhare|your)?\s*\d+(st|nd|rd|th)?\s*(house|bhav)/i;
function signals(turns) {
  const bot = turns.filter((t) => t.who === 'bot' && !t.error);
  return {
    replies: bot.length,
    invitations: bot.filter((t) => director.INVITATION_RE.test(t.text)).length,
    placementClaims: bot.filter((t) => PLACEMENT_RE.test(t.text)).length,
    avgChars: bot.length ? Math.round(bot.reduce((s, t) => s + t.text.length, 0) / bot.length) : 0,
    avgMs: bot.length ? Math.round(bot.reduce((s, t) => s + (t.ms || 0), 0) / bot.length) : 0,
    cost: bot.reduce((s, t) => s + (t.cost || 0), 0),
    errors: turns.filter((t) => t.error).length,
  };
}

function originalTurns(chat) {
  const t0 = chat.lines[0].t - 3;
  return chat.lines.map((l) => ({ who: l.who, at: l.t - t0, text: l.text }));
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function html(results, specs) {
  const cols = ['original', ...specs];
  const sigRow = (sig) => `${sig.replies} replies · ${sig.invitations} invitations · ${sig.placementClaims} chart claims · avg ${sig.avgChars} chars${sig.avgMs ? ` · avg ${(sig.avgMs / 1000).toFixed(1)}s` : ''}${sig.cost ? ` · $${sig.cost.toFixed(4)}` : ''}${sig.errors ? ` · ${sig.errors} errors` : ''}`;
  const col = (turns) => turns.map((t) => `<div class="m ${t.who}"><span class="t">${clock(t.at)}</span>${esc(t.text).replace(/\n/g, '<br>')}</div>`).join('');
  const chats = results.map((r) => `
<section><h2>${esc(r.title)}</h2>
<div class="grid" style="grid-template-columns:repeat(${cols.length},1fr)">
${cols.map((c) => `<div><h3>${c === 'original' ? 'What the customer got' : esc(c)}</h3><p class="sig">${sigRow(r.signals[c])}</p>${col(r.turns[c])}</div>`).join('')}
</div></section>`).join('');
  const totals = cols.map((c) => {
    const all = results.map((r) => r.signals[c]);
    const sum = (k) => all.reduce((s, x) => s + x[k], 0);
    return `<tr><td>${c === 'original' ? 'What customers got' : esc(c)}</td><td>${sum('replies')}</td><td>${sum('invitations')}</td><td>${sum('placementClaims')}</td><td>${all.length ? Math.round(sum('avgChars') / all.length) : 0}</td><td>${c === 'original' ? '' : `${(sum('avgMs') / all.length / 1000).toFixed(1)}s`}</td><td>${c === 'original' ? '' : `$${sum('cost').toFixed(3)}`}</td></tr>`;
  }).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Free chat model test</title><style>
body{font:14px/1.45 system-ui,sans-serif;margin:24px;background:#faf7f2;color:#222}
h2{margin-top:40px;border-top:2px solid #592a19;padding-top:12px}
.grid{display:grid;gap:14px}.grid>div{background:#fff;border-radius:10px;padding:10px;box-shadow:0 1px 3px #0002}
h3{margin:0 0 4px;font-size:14px}.sig{font-size:12px;color:#666;margin:0 0 8px}
.m{padding:6px 9px;border-radius:9px;margin:5px 0;max-width:92%}.m.me{background:#592a19;color:#fff;margin-left:auto}.m.bot{background:#f1e6dc}
.t{font-size:10px;opacity:.6;margin-right:6px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 10px;text-align:right}td:first-child{text-align:left}
</style></head><body><h1>Free 5-minute chat: same customers, different models</h1>
<p>Each customer's real messages replayed at their real times. "What the customer got" is the live transcript. Each model writes its own replies using the new conversation director. Chart claims = a reply stating a specific placement (lagna, dasha, "Saturn in 7th house"), which no model can know because no chart is calculated. Contains real customers' messages: do not share outside the team.</p>
<table><tr><th>Model</th><th>Replies</th><th>Invitations</th><th>Chart claims</th><th>Avg chars</th><th>Avg reply time</th><th>Cost (9 chats)</th></tr>${totals}</table>${chats}</body></html>`;
}

async function pool(items, n, fn) {
  const results = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; results[k] = await fn(items[k]); }
  }));
  return results;
}

(async () => {
  const input = arg('in');
  const outDir = arg('out');
  const specs = String(arg('models', 'claude:haiku,claude:sonnet')).split(',').filter(Boolean);
  const only = arg('only');
  if (!input || !outDir) { console.error('usage: --in <md> --out <dir> [--models a,b] [--only <chat id>]'); process.exit(2); }
  const repo = path.resolve(__dirname, '..', '..');
  if (path.resolve(outDir).startsWith(repo)) {
    // Inside the repo only where git ignores it, checked by git itself, so a typo cannot
    // put customer messages somewhere committable.
    const probe = path.join(path.resolve(outDir), 'report.html');
    const ignored = require('child_process').spawnSync('git', ['check-ignore', '-q', probe], { cwd: repo }).status === 0;
    if (!ignored) { console.error('--out inside the repo must be a git-ignored folder (e.g. astrowani-backend/eval-reports/): the transcripts are personal data'); process.exit(2); }
  }
  let chats = parseTranscripts(fs.readFileSync(input, 'utf8'));
  if (only) chats = chats.filter((c) => c.id === only);
  fs.mkdirSync(outDir, { recursive: true });
  console.log(`${chats.length} chats x ${specs.length} models`);
  const jobs = chats.flatMap((c) => specs.map((s) => ({ c, s })));
  const done = await pool(jobs, Number(arg('parallel', 6)), async ({ c, s }) => {
    const turns = await replay(c, s);
    console.log(`done ${c.id} ${s}: ${JSON.stringify(signals(turns))}`);
    return { id: c.id, spec: s, turns };
  });
  const results = chats.map((c) => {
    const turns = { original: originalTurns(c) };
    for (const d of done.filter((x) => x.id === c.id)) turns[d.spec] = d.turns;
    const sig = {};
    for (const k of Object.keys(turns)) sig[k] = signals(turns[k]);
    return { id: c.id, title: c.title, turns, signals: sig };
  });
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(outDir, 'report.html'), html(results, specs));
  console.log(`wrote ${path.join(outDir, 'report.html')}`);
})();
