// astrowani-backend/src/freeChatAi.js
//
// Astrowani free chat with private V4 handover, session-aware transport, and offline fallback.
// Restrict first name and chart to the sendProfile switch.
// A MODEL LIST, NOT ONE MODEL. Each Gemini model has its own free quota (measured
// 2026-09-13: 3.5/3.1 Flash Lite 500/day each, Gemma 4 14.4K/day each), and the
// same model swung from 0.9s to 14s between two tests an hour apart. So models are
// tried in the admin's order, each with a short time limit; one that is slow,
// overloaded, retired or out of quota is skipped (and remembered as blocked) and
// the next is tried, until the whole request's time budget runs out.
// Using several models of ONE key is ordinary use. Rotating several accounts' keys
// to multiply one model's FREE quota is not: Google's API terms forbid circumventing
// limits, which is why there is exactly one free key.
//
// SEVEN KEYS, 2026-11-09 (owner's decision; was six from 2026-10-03, five from 2026-10-02,
// four earlier that same day, three from 2026-09-20, two from 2026-09-14). Since
// 2026-12-04 ANY failure on one key moves straight on to the next (busy, slow, quota,
// network), interleaved with the model list - see attemptPlan(). Before that a key was
// only left once it was out of quota, so busy/slow errors never reached keys 2-7:
//
//   1. GEMINI_API_KEY             - free
//   2. GEMINI_API_KEY_CONSULT     - the "consult" key, a card-linked account with credit
//   3. GEMINI_API_KEY_PRODUCT     - the product key
//   4. GEMINI_API_KEY_STARTUP     - "Gemini Startup", a paid account the owner runs as a
//      free tier day-to-day, switched to only once keys 1-3 are all exhausted
//   5. GEMINI_API_KEY_WASTEEE006  - "wasteee006" (the owner's name for it), same kind of
//      account as the startup key
//   6. GEMINI_API_KEY_PRIYA       - "priya" (the owner's name for it), same kind of account
//      as the two before it, added as a sixth line of defence
//   7. GEMINI_API_KEY_KRISH       - "krish" (the owner's name for it, 2026-11-09), same kind
//      of account as the three before it, added as a seventh line of defence
//
// When the last key runs out too, the chat falls back to the scripted engine, which is
// what it has always done after the last key.
//
// The product key is deliberately treated EXACTLY like the others — no special quota
// assumptions, no skipping ahead to it, no "it's paid so hammer it" behaviour. The owner
// asked for it to be handled as a free key for now and will say when that changes; since
// every key already runs under identical rules, that is the default and nothing special
// had to be built to honour it.
//
// One condition on the product key, worth stating because it is the difference between
// ordinary use and a terms violation: it must be a key whose quota we are entitled to —
// a billing-enabled project, or a genuinely separate account of our own. Adding a THIRD
// free-tier key from another Google account purely to multiply one model's free quota is
// the circumvention the note above rules out, and this chain must not be used for that.

const axios = require('axios');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const { findCustomerByPhone, findCustomerById } = require('./customerLookup');
const { requireAdmin } = require('./adminRoutes');
const audienceRules = require('./audience');

const consultation = require('./freeChatConsultation');
const director = require('./freeChatDirector');
const {localContinuation} = require('./freeChatMoves');
const {getKundliContext} = require('./freeChatKundli');
const {isQuestion} = require('./freeChatMemory');
const sessions = require('./freeChatSessions').createSessions();
const { readGeminiStream } = require('./freeChatStream');
const { usageFor } = require('./freeChatUsage');
const JWT_SECRET = process.env.JWT_SECRET;
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://fxpoustnddrgumhwdcma.supabase.co';
const db = createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const SETTINGS_KEY = 'free_bot_chat_ai';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

// The whole reply, across every model tried. Shorter than the app's AI request
// timeout (18s), so the app always hears "fall back" from us first.
const REQUEST_BUDGET_MS = 15000;
// One attempt's turn. A healthy model answered in 1-3s on 2026-09-13; waiting
// longer than this is better spent on the next key. Was 6.5s, which let two slow
// models eat the whole budget before a second key was ever tried.
const PER_MODEL_TIMEOUT_MS = 4500;
// Below this much budget left, starting another attempt cannot finish in time.
const MIN_ATTEMPT_MS = 2000;
// A slot that timed out is skipped for this long, so the next customer's reply
// starts on a key/model that is answering instead of waiting out the same one.
const SLOW_BLOCK_MS = 60 * 1000;
const MAX_MODELS = 8;
const MODEL_NAME_RE = /^[a-z0-9.\-]+$/i;
// The chat is 5 minutes, but mark-used is fired on screen mount; a little slack
// covers slow networks. After this the customer is not in a free chat any more,
// and the endpoint must not become a free general-purpose AI.
const CHAT_WINDOW_MS = 15 * 60 * 1000;
// A real 5-minute chat is ~8-15 messages. Anything past this is not a chat.
const MAX_AI_CALLS_PER_CUSTOMER_PER_DAY = 40;
const MAX_MESSAGE_CHARS = 600;
const HISTORY_LIMIT = 24;
const MAX_INSTRUCTIONS_CHARS = 12000;

const DEFAULT_INSTRUCTIONS = director.DEFAULT_PERSONA_STYLE;

const DEFAULTS = {
  enabled: false,
  instructions: DEFAULT_INSTRUCTIONS,
  // Order measured from the VPS on 2026-09-13 (names from ListModels for this key):
  // 3.5 Flash Lite 0.9-1.7s, 3.1 Flash Lite 2.3s, Gemma 4 26B 2.3s once asked for
  // minimal thinking. gemma-4-31b-it is left out: no reply within 15s even then.
  // gemini-2.5-flash(-lite) are refused as "no longer available to new users".
  models: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemma-4-26b-a4b-it'],
  sendProfile: true,
  temperature: 0.8,
  // A reply that lands the instant the customer hits send reads as a machine,
  // not a pandit typing. The app keeps "typing…" up until this much time has
  // passed since the customer's message (AI time included): the reply's length
  // at `charsPerSecond`, kept between the min and max.
  typing: { minSeconds: 3, maxSeconds: 9, charsPerSecond: 15 },
};

function cleanTyping(t) {
  const n = (v, d, lo, hi) => {
    const x = Number(v);
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
  };
  const d = DEFAULTS.typing;
  const minSeconds = n(t?.minSeconds, d.minSeconds, 0, 20);
  return {
    minSeconds,
    maxSeconds: Math.max(minSeconds, n(t?.maxSeconds, d.maxSeconds, 0, 30)),
    charsPerSecond: n(t?.charsPerSecond, d.charsPerSecond, 1, 100),
  };
}

/** How long the app should show "typing…" for this reply, in ms. */
function typingMsFor(reply, typing) {
  const seconds = String(reply || '').length / typing.charsPerSecond;
  return Math.round(Math.min(typing.maxSeconds, Math.max(typing.minSeconds, seconds)) * 1000);
}

function cleanModels(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map((m) => (typeof m === 'string' ? m.trim() : ''))
    .filter((m) => m && MODEL_NAME_RE.test(m) && !seen.has(m) && seen.add(m))
    .slice(0, MAX_MODELS);
}


const state = {
  // model -> { until, reason } while that model should be skipped.
  modelBlocks: new Map(),
  statsDay: null,
  stats: null,
  lastError: null,
  perCustomer: new Map(), // customerId -> count, reset daily with stats
};

// Blocks and stats are kept per key: the same model can be out of quota on one key and
// fine on the next, so each key needs its own entry or a block on one would silently
// disable the model everywhere. The free key keeps the bare model name (it is the
// original, and changing it would orphan the stats already collected against it).
const TIER_SUFFIX = { consult: ' (consult key)', product: ' (product key)', startup: ' (startup key)', wasteee006: ' (wasteee006 key)', priya: ' (priya key)', krish: ' (krish key)' };
const slot = (model, tier) => `${model}${TIER_SUFFIX[tier] || ''}`;

// The consult key. GEMINI_API_KEY_PAID was its first name (2026-09-14) and is still
// accepted, so a VPS .env written with it keeps working.
const CONSULT_KEY = () => process.env.GEMINI_API_KEY_CONSULT || process.env.GEMINI_API_KEY_PAID || '';
// The product key (the owner's name for it, 2026-09-20). Deliberately NOT called _PAID:
// it is handled as a free key for now and the billing status is expected to change, so a
// name that asserts one would become a lie the next person reads as fact.
const PRODUCT_KEY = () => process.env.GEMINI_API_KEY_PRODUCT || process.env.GEMINI_API_KEY_3 || '';
// "Gemini Startup" (the owner's name for it, 2026-10-02): a paid account run as a free tier
// day-to-day, added as a fourth line of defence after the product key.
const STARTUP_KEY = () => process.env.GEMINI_API_KEY_STARTUP || '';
// "wasteee006" (the owner's name for it, 2026-10-02): same kind of account as the startup
// key.
const WASTEEE006_KEY = () => process.env.GEMINI_API_KEY_WASTEEE006 || '';
// "priya" (the owner's name for it, 2026-10-03): same kind of account as the two before it,
// added as a sixth and last line of defence.
const PRIYA_KEY = () => process.env.GEMINI_API_KEY_PRIYA || '';
// "krish" (the owner's name for it, 2026-11-09): same kind of account as the three before
// it, added as a seventh and last line of defence.
const KRISH_KEY = () => process.env.GEMINI_API_KEY_KRISH || '';

// The keys to try, in order: free, then consult, then product, then startup, then
// wasteee006, then priya, then krish. A key that is not set is simply absent from the chain, so the
// backend runs unchanged until the env var exists.
function geminiKeys() {
  const keys = [];
  if (process.env.GEMINI_API_KEY) keys.push({ tier: 'free', key: process.env.GEMINI_API_KEY });
  if (CONSULT_KEY()) keys.push({ tier: 'consult', key: CONSULT_KEY() });
  if (PRODUCT_KEY()) keys.push({ tier: 'product', key: PRODUCT_KEY() });
  if (STARTUP_KEY()) keys.push({ tier: 'startup', key: STARTUP_KEY() });
  if (WASTEEE006_KEY()) keys.push({ tier: 'wasteee006', key: WASTEEE006_KEY() });
  if (PRIYA_KEY()) keys.push({ tier: 'priya', key: PRIYA_KEY() });
  if (KRISH_KEY()) keys.push({ tier: 'krish', key: KRISH_KEY() });
  return keys;
}

function isBlocked(model) {
  const b = state.modelBlocks.get(model);
  if (!b) return false;
  if (Date.now() >= b.until) { state.modelBlocks.delete(model); return false; }
  return true;
}

function block(model, ms, reason) {
  state.modelBlocks.set(model, { until: Date.now() + ms, reason });
}

function istDayKey() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}

function stats() {
  const day = istDayKey();
  if (state.statsDay !== day) {
    state.statsDay = day;
    state.stats = { aiReplies: 0, rescued: 0, fallbacks: {}, byModel: {}, sessions: { full:0, hits:0, resync:0 } };
    state.perCustomer = new Map();
  }
  return state.stats;
}

function countFallback(reason) {
  const s = stats();
  s.fallbacks[reason] = (s.fallbacks[reason] || 0) + 1;
}

// Per model: replies it gave, and each way it failed, today.
function countModel(model, outcome, usage, ms) {
  const s = stats();
  const m = s.byModel[model] || (s.byModel[model] = { replies: 0, failures: {} });
  m.providerMs = (m.providerMs || 0) + ms;
  if (usage) {
    const totals = m.tokens ||= { input:0, cached:0, output:0, thinking:0, hits:0, measured:0, estimatedUsd:0, priced:0 };
    for (const field of ['input','cached','output','thinking']) totals[field] += usage[field];
    if(usage.cached>0) totals.hits++;
    totals.measured++;
    if (usage.cost != null) { totals.estimatedUsd += usage.cost; totals.priced++; }
  }
  if (outcome === 'reply') m.replies++;
  else m.failures[outcome] = (m.failures[outcome] || 0) + 1;
}

// Gemini's per-day quotas reset at midnight Pacific time. DST can put this an
// hour off twice a year; the cost of that is one wasted call, not an outage.
function msUntilPacificMidnight() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date());
  const get = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
  const elapsed = ((get('hour') % 24) * 3600 + get('minute') * 60 + get('second')) * 1000;
  return 24 * 3600 * 1000 - elapsed + 2 * 60 * 1000;
}

async function loadConfig() {
  let parsed = {};
  try {
    const { data } = await db.from('app_settings').select('value').eq('key', SETTINGS_KEY).limit(1);
    if (data && data.length && data[0].value) parsed = JSON.parse(data[0].value) || {};
  } catch (_) { parsed = {}; }
  const merged = { ...DEFAULTS, ...parsed };
  merged.enabled = merged.enabled === true || merged.enabled === 'true';
  merged.sendProfile = merged.sendProfile === true || merged.sendProfile === 'true';
  merged.temperature = Math.min(1.5, Math.max(0, Number(merged.temperature) || DEFAULTS.temperature));
  if (typeof merged.instructions !== 'string' || !merged.instructions.trim()) merged.instructions = DEFAULT_INSTRUCTIONS;
  // Saved before the model list existed: a single `model` string.
  let models = cleanModels(parsed.models);
  if (!models.length && typeof parsed.model === 'string') models = cleanModels([parsed.model]);
  merged.models = models.length ? models : [...DEFAULTS.models];
  delete merged.model;
  merged.typing = cleanTyping(parsed.typing);
  return merged;
}

// The persona the AI speaks as: name and gender from the admin's persona card
// (app_settings free_bot_chat_persona). Gender decides Hindi verb forms — a woman
// says "dekhti hoon", a man "dekhta hoon". Defaults to the current persona, a woman.
async function personaArgs() {
  const p = await loadPersona();
  return { personaName: p.name, personaGender: p.gender };
}

async function loadPersona() {
  const fallback = { name: 'Acharya Priya', gender: 'female' };
  try {
    const { data } = await db.from('app_settings').select('value').eq('key', 'free_bot_chat_persona').limit(1);
    const p = data && data.length && data[0].value ? JSON.parse(data[0].value) : null;
    return {
      name: (typeof p?.name === 'string' && p.name.trim()) || fallback.name,
      gender: p?.gender === 'male' ? 'male' : 'female',
    };
  } catch (_) {
    return fallback;
  }
}

async function resolveCustomer(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return null;
  let decoded;
  try {
    decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
  } catch (_) {
    return null;
  }
  // acquisition_source/_raw ride along for the audience check below — no extra query.
  const cols = 'id, name, gender, dob, time_of_birth, place_of_birth, marital_status, free_bot_chat_credited_at, acquisition_source, acquisition_raw';
  let customer = null;
  if (decoded.phone) customer = await findCustomerByPhone(db, decoded.phone, cols);
  const userId = decoded.userId || decoded._id || decoded.id;
  if (!customer && userId) customer = await findCustomerById(db, userId, cols);
  return customer;
}


// Newer Gemini models "think" before answering by default, which made the first
// real test (gemini-3.5-flash-lite, 2026-09-13) blow the 10s timeout. A 1-3
// sentence chat reply needs no reasoning, so ask for the least thinking the
// model allows. Gemini 3+ takes a level; 2.x takes a token budget (0 = off).
function thinkingConfigFor(model) {
  // Gemma 4 also thinks by default: on 2026-09-13 gemma-4-26b-a4b-it spent a
  // 300-token cap without producing text, and gemma-4-31b-it ran past 6.5s on a
  // two-letter message. If it rejects the field, tryModel retries without it.
  if (/^gemini-[3-9]/i.test(model) || /^gemma-[4-9]/i.test(model)) return { thinkingLevel: 'minimal' };
  if (/^gemini-2\.5/i.test(model)) return { thinkingBudget: 0 };
  return null;
}
const noThinkingConfigModels = new Set();

const isGemma = (model) => /^gemma/i.test(model);

const CHAT_OPENED_TURN = '[The customer has just opened the free chat and has not typed yet. Greet them warmly in one or two sentences and invite them to share what is on their mind.]';

/** App messages ({sender:'me'|'bot', message}) -> Gemini contents. */
function toContents(history, opening, quietSeconds = 0, anchors = []) {
  const cleaned = (Array.isArray(history) ? history : [])
    .filter((m) => m && typeof m.message === 'string' && m.message.trim())
    .filter((_, i, all) => i >= all.length - HISTORY_LIMIT || anchors.includes(i))
    .map((m) => ({
      role: m.sender === 'me' ? 'user' : 'model',
      parts: [{ text: m.message.slice(0, MAX_MESSAGE_CHARS) }],
    }));
  if (opening || !cleaned.some((c) => c.role === 'user')) {
    return [{ role: 'user', parts: [{ text: CHAT_OPENED_TURN }] }];
  }
  // Gemini requires the conversation to start with a user turn, and this chat
  // starts with the astrologer's greeting. That greeting used to be dropped to
  // satisfy the rule, so the model never saw it had already said "Namaste" and
  // greeted again on the customer's first message (seen in admin, 2026-09-13).
  // Keep it, behind the same synthetic "chat opened" turn that produced it.
  if (cleaned[0].role !== 'user') {
    cleaned.unshift({ role: 'user', parts: [{ text: CHAT_OPENED_TURN }] });
  }
  // Two consecutive same-role turns (e.g. the customer sent twice while a reply
  // was typing) are merged, which every model accepts.
  const merged = [];
  for (const c of cleaned) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === c.role) prev.parts[0].text += `\n${c.parts[0].text}`;
    else merged.push({ role: c.role, parts: [{ text: c.parts[0].text }] });
  }
  if (quietSeconds > 0 && merged.at(-1).role==='model') merged.push({role:'user',parts:[{text:'[Customer silent for '+Math.round(quietSeconds)+' seconds.]'}]});
  return merged;
}

/**
 * Request body for one model. Gemma on the Gemini API does not accept
 * systemInstruction, so for Gemma the instructions lead the first user turn.
 */
function buildBody(model, system, contents, temperature, withThinkingConfig) {
  const body = {
    contents,
    generationConfig: {
      temperature,
      maxOutputTokens: /^gemini-3/i.test(model) ? 384 : 1024,
      ...(withThinkingConfig ? { thinkingConfig: thinkingConfigFor(model) } : {}),
    },
  };
  if (isGemma(model)) {
    const [first, ...rest] = contents;
    body.contents = [
      { role: 'user', parts: [{ text: `${system}\n\n---\nThe conversation starts now.\n\n${first.parts.map(p => p.text).join('')}` }] },
      ...rest,
    ];
  } else {
    body.systemInstruction = { parts: [{ text: system }] };
  }
  return body;
}

/**
 * One model, one attempt. Resolves { reply } or { fail, reason, detail, final }.
 * `final` means trying another model would not help (the prompt itself was
 * blocked). Never throws. Updates that model's block state.
 */
async function tryModel({ key, tier = 'free', model, system, contents, temperature, timeoutMs, analyst = false }) {
  const blockKey = slot(model, tier);
  const start = Date.now();
  const streaming = /^gemini-3/i.test(model) && process.env.FREE_CHAT_STREAM !== 'false';
  const request = async (withThinkingConfig) => {
    const remaining = withThinkingConfig ? timeoutMs : Math.max(1, timeoutMs - (Date.now()-start));
    const method = streaming ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const options = { headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, timeout: remaining };
    if (streaming) {
      options.responseType = 'stream';
      options.signal = AbortSignal.timeout(remaining);
    }
    try {
      const response = await axios.post(GEMINI_BASE+'/'+encodeURIComponent(model)+':'+method,
        buildBody(model, system, contents, temperature, withThinkingConfig), options);
      if (streaming && response.data?.[Symbol.asyncIterator]) {
        return {data:await readGeminiStream(response.data,start)};
      }
      return response;
    } catch (err) {
      if (options.signal?.aborted) throw new Error('timeout');
      const body = err.response?.data;
      if (streaming && typeof body?.destroy === 'function') {
        let raw = '';
        try {
          for await (const chunk of body) { raw += chunk.toString(); if (raw.length>16384) break; }
          err.response.data = JSON.parse(raw);
        } catch { err.response.data = {}; }
      }
      throw err;
    }
  };

  try {
    let data;
    const useThinkingConfig = !noThinkingConfigModels.has(model) && !!thinkingConfigFor(model);
    try {
      ({ data } = await request(useThinkingConfig));
    } catch (err) {
      // A model that does not know the thinking setting answers 400 naming it.
      // Retry once without it, and never send it to that model again.
      const msg = err.response?.data?.error?.message || '';
      if (useThinkingConfig && err.response?.status === 400 && /thinking/i.test(msg)) {
        noThinkingConfigModels.add(model);
        ({ data } = await request(false));
      } else {
        throw err;
      }
    }

    const usage = usageFor(model, data?.usageMetadata);
    if (usage && data.firstMs != null) usage.firstMs = data.firstMs;
    if (data?.promptFeedback?.blockReason) {
      return { fail: true, usage, reason: 'blocked', detail: data.promptFeedback.blockReason, final: true };
    }
    const candidate = data?.candidates?.[0];
    const text = (candidate?.content?.parts || [])
      .map((p) => (typeof p.text === 'string' && !p.thought ? p.text : ''))
      .join('')
      .trim();
    if (['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST'].includes(candidate?.finishReason)) {
      return { fail:true, usage, reason:'blocked', final:true };
    }
    if (!text || (candidate?.finishReason && candidate.finishReason !== 'STOP')) {
      return { fail: true, usage, reason: 'empty', detail: candidate?.finishReason || 'no text' };
    }
    // Markdown the model slipped in anyway renders as literal symbols in the app.
    const reply = text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#+\s*/gm, '').slice(0, 1200);
    return { reply, usage };
  } catch (err) {
    const status = err.response?.status;
    const apiError = err.response?.data?.error;
    const detail = apiError?.message || err.message;
    // Both keys are handled by exactly the same rules below (owner's decision 2026-09-14).
    if (status === 429) {
      // Per-minute limits clear in a minute; per-day limits clear at midnight Pacific.
      const quotaIds = JSON.stringify(apiError?.details || []);
      const perDay = /PerDay/i.test(quotaIds) || /per day|daily/i.test(detail || '');
      block(blockKey, perDay ? msUntilPacificMidnight() : 60 * 1000, perDay ? 'daily limit' : 'per-minute limit');
      return { fail: true, reason: 'quota', detail };
    }
    if (status === 404 || (status === 400 && /not (found|supported)|no longer available/i.test(detail || ''))) {
      // Retired or misspelled. Checked again in an hour in case it was a blip.
      block(blockKey, 60 * 60 * 1000, 'unavailable');
      return { fail: true, reason: `http_${status}`, detail };
    }
    if (status === 500 || status === 503) {
      // "High demand" / internal error: give it a couple of minutes.
      block(blockKey, 2 * 60 * 1000, 'overloaded');
      return { fail: true, reason: `http_${status}`, detail };
    }
    if (err.code === 'ECONNABORTED' || /timeout/i.test(err.message)) {
      if (!analyst) block(blockKey, SLOW_BLOCK_MS, 'slow');
      return { fail: true, reason: 'timeout', detail };
    }
    return { fail: true, reason: status ? `http_${status}` : 'network', detail };
  }
}

// ── Day-by-day record (Bird Eye → Free Chat → "AI health, day by day") ────────────
// The counters above live in memory and are gone at midnight, so nothing could show
// whether a change helped. Every reply request therefore also sends ONE PostHog event,
// `free_chat_ai_result`: AI or scripted, why, how many tries, which key answered, and
// whether a later key rescued it. Same project the app reports to; the key below is the
// public write-only one already inside every APK. Fire-and-forget: a PostHog outage
// must never slow or fail a customer's reply.
const POSTHOG_CAPTURE_URL = 'https://us.i.posthog.com/capture/';
const POSTHOG_PROJECT_API_KEY = process.env.POSTHOG_PROJECT_API_KEY || 'phc_xheDnkQ5TTg5BsjemUVoJyosxqF9hjJQiuyvo6boxetJ';
// Only the real server counts as production, so a laptop running a test never lands
// in the admin's charts (every Bird Eye query filters environment = 'production').
const ANALYTICS_ENV = process.env.ENABLE_SESSION_MANAGER === 'true' ? 'production' : 'development';

function recordResult({ customerId, outcome, reason, attempts = [], model = null, retry = false, opening = false }) {
  try {
    const tried = attempts.filter((a) => !a.skipped);
    const delivery = tried.filter(a => a.role !== 'analyst');
    const winner = delivery.find((a) => a.ok);
    axios.post(POSTHOG_CAPTURE_URL, {
      api_key: POSTHOG_PROJECT_API_KEY,
      event: 'free_chat_ai_result',
      distinct_id: String(customerId || 'server'),
      properties: {
        environment: ANALYTICS_ENV,
        outcome, // 'ai' | 'scripted'
        reason: outcome === 'ai' ? null : reason,
        tries: delivery.length,
        provider_ms: tried.reduce((n,a)=>n+a.ms,0),
        usage_by_attempt: tried.map(a => ({ role:a.role || 'voice', model:a.model, ms:a.ms, ...a.usage })),
        keys_tried: new Set(tried.map((a) => a.tier)).size,
        rescued: !!winner && delivery.length > 1,
        key: winner ? winner.tier : null,
        model: model || null,
        retry: !!retry, // the app's second ask for the same message
        opening: !!opening,
        $process_person_profile: false,
      },
      timestamp: new Date().toISOString(),
    }, { timeout: 3000 }).catch(() => {});
  } catch (_) { /* never let analytics touch a reply */ }
}

/**
 * The order attempts are made in, as [keyIndex, modelIndex] pairs, covering every
 * key x model once. Attempt i goes to key i % K, so consecutive attempts are on
 * different accounts, and the model shifts as well, so a model that is busy
 * everywhere is not simply retried on the next key. Attempt 0 is always key 1 with
 * the admin's first model, exactly as before.
 */
function attemptPlan(keyCount, modelCount) {
  const plan = [];
  const seen = new Set();
  const total = keyCount * modelCount;
  for (let i = 0; i < total; i++) {
    const k = i % keyCount;
    const m = (i + Math.floor(i / keyCount)) % modelCount;
    const id = `${k}:${m}`;
    if (!seen.has(id)) { seen.add(id); plan.push([k, m]); }
  }
  // Anything the formula missed (it should not) is appended, so no slot is lost.
  for (let k = 0; k < keyCount; k++) {
    for (let m = 0; m < modelCount; m++) {
      if (!seen.has(`${k}:${m}`)) { seen.add(`${k}:${m}`); plan.push([k, m]); }
    }
  }
  return plan;
}

function checkReading(reply, facts, chart, history) {
  const input = history.filter(m => m.sender === 'me').map(m => m.message).join(' ');
  const hindi = /[\u0900-\u097f]/u.test(facts.pending.join(' '));
  reply = reply.replace(/\bserver chart\b/giu,'kundli').replace(/\bTHIS TURN\b/gu,'');
  if (facts.caseState.intent === 'concept') return reply;
  const scenario = facts.memory.scenario;
  if (scenario?.brief && reply.toLowerCase().includes(scenario.brief.toLowerCase().replace(/[.]$/u,''))) {
    if (scenario.id === 'online_activity') return hindi ? 'ऑनलाइन होने से किससे बात हुई ये नहीं पता चलता जी' :
      'online tha ji, kisse baat hui ye nhi pta';
    return null;
  }
  if (facts.topic === 'job' && /\b(?:kal|aaj|tomorrow|today)\b|कल ही/iu.test(reply) &&
      !/\b(?:kal|aaj|tomorrow|today)\b|कल|आज/iu.test(input) &&
      /\b(?:result|selection|exam|paper|tier)\b|परीक्षा|रिजल्ट/iu.test(input)) {
    return hindi ? 'रिजल्ट की तारीख अभी पक्की नहीं बता सकते जी' : 'result ki date abhi pakki nhi bata skte ji';
  }
  if (facts.topic === 'betrayal' && /\b(?:chart|kunda?li)\b/iu.test(reply) && facts.caseState.intent !== 'chart') {
    return hindi ? 'सिर्फ शक से धोखा तय नहीं होता जी' : 'sirf shak se ye nahi keh skte ki wo dhokha de rhe hain';
  }
  if (!chart && /\b(?:yog (?:\w+ ){0,3}(?:hai|nhi|nahi|dikh|ban|bna)|(?:kundli|chart) (?:me|mein) (?:dikh|dekh)|(?:shani|shukra|guru|mangal|rahu|ketu) (?:ka asar|ki dasha|ka prabhav))|योग (?:बन|है|नहीं|दिख)/iu.test(reply)) {
    if (facts.topic === 'business_money' && /payment|paisa|paise|पैस/iu.test(input)) {
      return hindi ? 'पैसे कब आएंगे ये पक्का नहीं कह सकते जी' : 'payment kab aayegi ye pakka nhi bol skte ji';
    }
    return hindi ? 'अभी आपकी कुंडली की जानकारी नहीं दिख रही जी' : 'abhi aapki kundli ki details nhi dikh rhi ji';
  }
  if (facts.topic === 'marriage' && /\b(?:ghar ?wal\w*|family|parents)\b/iu.test(reply) &&
      !/\b(?:ghar|gharwal\w*|family|parents|papa|mummy)\b/iu.test(input) &&
      /\b(?:lagega|intez\w*|wait|der|delay|mana|time|samay)\b/iu.test(reply)) {
    return hindi ? 'शादी की तारीख अभी तय नहीं बता सकते जी' : 'shaadi ki date abhi pakki nhi bata skte ji';
  }
  if (facts.topic === 'job' && /interview.{0,16}(?:a[c]+h+[ae]|badhiya|badiya|good|well)/iu.test(reply) &&
      !/interview.{0,16}(?:a[c]+h+[ae]|badhiya|badiya|good|well)/iu.test(input)) {
    return hindi ? 'इंटरव्यू का नतीजा अभी तय नहीं है जी' : 'selection ka abhi pakka nhi keh skte ji';
  }
  return reply;
}


/**
 * Walks the keys and models. Resolves { reply, model, attempts } or
 * { fallback, reason, detail, attempts }. Never throws.
 */
async function generate({ config, customer, history, opening, secondsLeft, language, personaName, personaGender, models, ignoreBlocks, onlyTier, affinity, notebook = {}, quietSeconds = 0 }) {
  // The server owns this session's notebook. Never return it in the response.
  const v4 = process.env.FREE_CHAT_ENGINE !== 'v3';
  // Earlier notes can refer to placements. Clear them on any sharing change.
  if (opening || notebook.share !== !!config.sendProfile || !v4) {
    notebook.text = '';
    notebook.share = !!config.sendProfile;
  }
  const deadline = Date.now() + REQUEST_BUDGET_MS;
  history = (Array.isArray(history) ? history : []).slice(-160)
    .filter(m => !m?.holding && typeof m?.message === 'string' && m.message.trim())
    .map(m => ({ sender:m.sender, message:m.message.slice(0, MAX_MESSAGE_CHARS) }));
  const { system: base, instructions, facts } = v4
    ? { facts: director.analyse(opening ? [] : history, secondsLeft, opening ? 0 : quietSeconds) }
    : director.buildSystemPrompt({
      adminInstructions: config.instructions, customer, sendProfile: config.sendProfile,
      personaName, personaGender, secondsLeft, history: opening ? [] : history,
      language, quietSeconds: opening ? 0 : quietSeconds,
    });
  if (!opening && facts.caseState.intent === 'safety') {
    return { reply: "abhi aapki safety sabse pehle hai\nagar turant khatra hai, local emergency help ko call karein\nho sake toh kisi trusted insaan ko abhi paas bulayein", model: "local:direct", attempts: [] };
  }
  if (!opening && facts.caseState.intent === 'identity') {
    return { reply: "main Astrowani ka AI assistant hu", model: "local:direct", attempts: [] };
  }
  const pack = director.TOPIC_PACKS[facts.topic];
  if (!opening && facts.caseState.intent === 'remedy' && facts.secondsLeft <= director.CLOSING_AT_SECONDS &&
      !facts.upayStarted && pack && !/[\u0900-\u097f]/u.test(facts.pending.join(' '))) {
    return { reply: pack.ritual, model:'local:direct', attempts:[] };
  }
  const keys = geminiKeys().filter(k => !onlyTier || k.tier === onlyTier);
  if (!keys.length) return { fallback:true, reason:onlyTier ? 'no_'+onlyTier+'_key' : 'no_api_key', attempts:[] };
  const { intent } = facts.caseState;
  const { scenario, known, asked } = facts.memory;
  const missingDetail = scenario?.question && !known.includes(scenario.slot) && !asked.includes(scenario.slot);
  if (quietSeconds && (!missingDetail || facts.lastBotHadQ || intent !== 'idle')) {
    return { fallback:true, reason:'nothing_to_add', attempts:[] };
  }
  const current = facts.pending.join(' ');
  const roman = !/[\u0900-\u097f]/u.test(current);
  if (intent === 'chart' && /^(?:meri |ab )?(?:maha)?dasha\b|^(?:meri |ab )?(?:kaunsi|konsi) dasha\b/iu.test(current) && roman &&
      !/\b(?:aur|and|matlab)\b/iu.test(current)) {
    return { reply: 'abhi dasha ki detail nhi dikh rhi ji', model:'local:direct', attempts:[] };
  }
  const contents = toContents(history, opening, opening ? 0 : quietSeconds, facts.memory.anchors);
  let chart = '';
  const otherPerson = /\b(?:uski|uska|unki|unka|his|her|their|partner ki|partner ka|boyfriend ki|girlfriend ki|bete ki|beti ki|bhai ki|wife ki|husband ki) (?:kunda?li|rashi|lagna|dasha|chart|birth chart|job|shaadi)|उसकी कुंडली|उसका लग्न/iu.test(current);
  if (config.sendProfile && customer && !opening && !quietSeconds && !otherPerson &&
      ['chart', 'timing', 'outcome', 'decision', 'respond', 'follow_up'].includes(intent)) {
    chart = await getKundliContext({
      customer, topic: intent === 'chart' ? 'chart' : facts.topic, secondsLeft: facts.secondsLeft,
    }).catch(() => '');
  }
  const traditionalMeaning = Boolean(chart && /\b(?:matlab|matlb|meaning|mean|iska asar|iska effect)\b|मतलब|असर/iu.test(current));
  let system, notes = '';
  const attempts = [];
  if (v4) {
    const prior = notebook.text || '';
    const refresh = consultation.shouldPlan(facts, prior, quietSeconds);
    if (refresh) {
      const selected = models || config.models;
      const override = process.env.FREE_CHAT_ANALYST_MODEL;
      const analyst = !models && /^gemini-[a-z0-9.-]+$/i.test(override || '') ? override : selected[0];
      const candidates = [...keys].sort((a,b) => Number(b.tier === affinity?.tier) - Number(a.tier === affinity?.tier));
      const project = candidates.find(k => ignoreBlocks || !isBlocked(slot(analyst,k.tier)));
      const timeoutMs = Math.min(3800, deadline - Date.now() - 5500);
      if (project && timeoutMs >= 1000) {
        const start = Date.now();
        const result = await tryModel({
          ...project, model:analyst, temperature:0.25, timeoutMs, analyst:true,
          ...consultation.analystInput(history, prior, chart, facts),
        });
        notes = consultation.validNote(result.reply);
        const ms = Date.now()-start;
        const name = slot(analyst, project.tier);
        const reason = notes ? undefined : result.reason || 'invalid_note';
        // Do not put provider error bodies or generated notes in telemetry.
        attempts.push({role:'analyst',model:name,tier:project.tier,ms,usage:result.usage,ok:!!notes,reason});
        countModel(name + ' [analyst]', reason || 'reply', result.usage, ms);
        if (result.final) return {fallback:true, reason:result.reason, attempts};
      }
      // If the update failed, reason from raw dialogue alone. Rebuild the
      // handover on the next substantive turn instead of trusting stale facts.
      notebook.text = notes;
    } else if (!facts.caseState.flags.correction && intent !== 'consequential') {
      notes = prior;
    }
    ({system} = consultation.voiceInput({
      personaName, personaGender, customer, config, chart, facts, notes,
      quiet:quietSeconds, contents,
    }));
  } else {
    const prompt = traditionalMeaning ? instructions +
      '\nExplain the last placement they asked about for the requested area of life. Use its name and traditional meaning. No question.' : base;
    system = instructions + (chart ? '\nPersonal placements: ' + chart +
      '\nUse one supplied placement. Explain its significance as a possibility in simple Hinglish. Never mention a server or data.' :
      '\nNo verified chart. Never mention astrology data unless explicitly asked. Do not infer timelines, performance, family approval or other people’s motives.');
    const cue = prompt.slice(instructions.length).trim();
    if (cue) contents.at(-1).parts.push({text: '\n' + cue});
    const move = (!chart || facts.memory.noContact) && !quietSeconds && localContinuation(facts);
    if (move) return { reply: move, model: isQuestion(move) ? 'local:clarifier' : 'local:direct', attempts: [] };
  }
  const allowIdle = Boolean(missingDetail && !traditionalMeaning && !facts.memory.noContact && !quietSeconds && facts.secondsLeft > 70 &&
    ['timing','outcome','respond','decision'].includes(intent) && !facts.memory.answeredSlot &&
    !facts.lastBotHadQ && facts.timesAsked === 1 && !facts.caseState.flags.correction &&
    facts.mentalState !== 'reassurance_loop');
  let last = null;
  const preferred = process.env.FREE_CHAT_COMPLEX_MODEL || '';
  const complex = !opening && !quietSeconds && facts.secondsLeft > 30 &&
    (chart || facts.memory.returning || facts.caseState.flags.correction ||
      ['verify', 'decision', 'follow_up'].includes(intent));
  const boost = !models && complex && /^gemini-[a-z0-9.-]+$/i.test(preferred) &&
    !config.models.includes(preferred);
  const list = boost ? [...config.models, preferred] : models || config.models;
  const plan = boost
    ? [[0, list.length - 1], ...attemptPlan(keys.length, config.models.length)
      .map(([k, m]) => [(k + 1) % keys.length, m])]
    : attemptPlan(keys.length, list.length);
  if (affinity && !models && !onlyTier) {
    const index = plan.findIndex(([k,m]) => keys[k].tier === affinity.tier && list[m] === affinity.model && (!boost || m !== list.length-1));
    if (index > (boost ? 1 : 0)) plan.splice(boost ? 1 : 0, 0, ...plan.splice(index,1));
  }

  // ANY failure moves on to the next attempt, on the NEXT KEY (owner, 2026-12-04:
  // "for any problem from key 1 switch to key 2"). Until then only a key that was
  // out of quota handed over, so a busy (503) or slow key 1 sent the customer to the
  // scripted chat while six other keys sat unused - 267 of 305 fallbacks in the 14
  // days to 2026-12-03. The plan also changes the MODEL as it changes key, because
  // "high demand" is usually one model being busy everywhere, not one account.
  //
  // Slots blocked for being busy or slow are skipped on the first pass; if that leaves
  // nothing tried, a second pass tries them anyway, because a two-minute "overloaded"
  // mark is a guess and a guess must not cost a customer their reply. Quota and
  // retired-model blocks are always respected.
  const SOFT_BLOCK = /overloaded|slow/;

  // One attempt. Returns 'reply' | 'stop' (out of time, or a final failure) | 'next'.
  let won = null;
  const attempt = async (keyIndex, modelIndex) => {
    const { tier, key } = keys[keyIndex];
    const model = list[modelIndex];
    const name = slot(model, tier);
    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) {
      attempts.push({ model: name, tier, skipped: 'out of time' });
      return 'stop';
    }
    const startedAt = Date.now();
    const result = await tryModel({
      key, tier, model, system, contents, temperature: config.temperature,
      // A one-slot run (the admin's single-key/model test) gets the whole budget, so it
      // shows the model's real speed rather than a 4.5s cut-off.
      timeoutMs: plan.length === 1 ? remaining : Math.min(PER_MODEL_TIMEOUT_MS, remaining),
    });
    const ms = Date.now() - startedAt;
    if (v4 && result.fail) delete result.detail; // Provider errors may quote private input.
    if (v4 && result.reply) {
      result.reply = consultation.visibleReply(result.reply, notes);
      if (!result.reply) result.reason = 'private_text';
    }
    if (result.reply) {
      result.reply = checkReading(result.reply, facts, chart, history);
      if (!result.reply) result.reason = 'echoed_instructions';
    }
    if (result.reply) {
      countModel(name, 'reply', result.usage, ms);
      attempts.push({ role:'voice', model: name, tier, ms, usage: result.usage, ok: true });
      won = { reply: result.reply, model: name, affinity: boost && model === preferred ? undefined : {tier,model} };
      return 'reply';
    }
    countModel(name, result.reason, result.usage, ms);
    attempts.push({ role:'voice', model: name, tier, ms, usage: result.usage, reason: result.reason, detail: String(result.detail || '').slice(0, 200) });
    last = result;
    return result.final ? 'stop' : 'next';
  };

  // Pass 1: everything not blocked, in plan order.
  const softSkipped = [];
  let outcome = 'next';
  for (const [keyIndex, modelIndex] of plan) {
    const name = slot(list[modelIndex], keys[keyIndex].tier);
    if (!ignoreBlocks && isBlocked(name)) {
      const why = state.modelBlocks.get(name).reason;
      attempts.push({ model: name, tier: keys[keyIndex].tier, skipped: why });
      if (SOFT_BLOCK.test(why)) softSkipped.push([keyIndex, modelIndex]);
      continue;
    }
    outcome = await attempt(keyIndex, modelIndex);
    if (outcome !== 'next') break;
  }
  // Pass 2: only if pass 1 found nothing it was allowed to try at all.
  if (outcome === 'next' && !last && softSkipped.length) {
    for (const [keyIndex, modelIndex] of softSkipped) {
      outcome = await attempt(keyIndex, modelIndex);
      if (outcome !== 'next') break;
    }
  }
  if (won) {
    if (attempts.some((a) => a.role !== 'analyst' && a.reason)) stats().rescued++;
    return { ...won, attempts, allowIdle: allowIdle && !isQuestion(won.reply) };
  }

  // Recover from a provider outage with a reviewed continuation when it fits.
  // Never override a safety block or substitute a guess for a personal chart.
  if (v4 && !last?.final && !opening && !quietSeconds && (!chart || facts.memory.noContact)) {
    const move = localContinuation(facts);
    if (move) return {reply:move, model:'local:recovery', attempts, allowIdle:false};
  }
  if (!last) {
    const delivery = attempts.filter(a => a.role !== 'analyst');
    const allBlocked = delivery.length && delivery.every((a) => a.skipped && a.skipped !== 'out of time');
    return { fallback: true, reason: allBlocked ? 'all_models_blocked' : 'no_models', attempts };
  }
  return { fallback: true, reason: last.reason, detail: last.detail, attempts };
}

const h = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error(`[freeChatAi] ${req.method} ${req.path}:`, err.message);
  // Even an internal error is a fallback for the customer, never a 500 they see.
  if (req.path.startsWith('/api/free-bot-chat/')) {
    countFallback('server_error');
    return res.status(200).json({ success: true, fallback: true, reason: 'server_error' });
  }
  return res.status(500).json({ success: false, message: 'Something went wrong' });
});

module.exports = function registerFreeChatAiRoutes(app) {
  // Customer app: next reply in the free chat. Always 200.
  app.post('/api/free-bot-chat/reply', h(async (req, res) => {
    let customerIdForLog = null;
    const fallback = (reason, attempts) => {
      recordResult({ customerId: customerIdForLog, outcome: 'scripted', reason, attempts, retry: req.body?.retry === true, opening: req.body?.opening === true });
      countFallback(reason);
      return res.status(200).json({ success: true, fallback: true, reason });
    };

    const customer = await resolveCustomer(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });
    customerIdForLog = customer.id;

    const config = await loadConfig();
    if (!config.enabled) return fallback('disabled');

    // Audience gate. Until now the ONLY thing deciding who gets a free chat lived in
    // the app (Home.js), so anything calling this endpoint directly burned Gemini
    // quota regardless. This is the server-side half, so an admin turning the offer
    // off for a paid-traffic segment actually protects the spend rather than just
    // hiding a button. Falls back to the scripted engine rather than erroring, so a
    // blocked customer who somehow reached the screen still gets a coherent reply.
    if (!(await audienceRules.isAllowed(customer, 'free_chat'))) return fallback('not_in_audience');

    // Only inside a free chat that started recently. A null timestamp means the
    // screen's mark-used call has not landed yet (it races the opening message).
    const startedAt = customer.free_bot_chat_credited_at ? Date.parse(customer.free_bot_chat_credited_at) : null;
    if (startedAt && Date.now() - startedAt > CHAT_WINDOW_MS) return fallback('outside_chat_window');

    const body = req.body || {};
    const snapshot = sessions.read(customer, body);
    if (body.sessionV3 === true) stats().sessions[!snapshot ? 'resync' : snapshot.id ? 'hits' : 'full']++;
    if (!snapshot) return res.status(200).json({ success:true, resync:true });
    stats();
    const used = state.perCustomer.get(customer.id) || 0;
    if (used >= MAX_AI_CALLS_PER_CUSTOMER_PER_DAY) return fallback('customer_cap');
    state.perCustomer.set(customer.id, used + 1);

    const {history, affinity} = snapshot;
    const last = history[history.length - 1];
    if (last && typeof last.message === 'string' && last.message.length > MAX_MESSAGE_CHARS * 3) {
      return fallback('message_too_long');
    }

    const result = await generate({
      config,
      customer,
      history, affinity, notebook: snapshot.notebook,
      opening: body.opening === true,
      secondsLeft: Number(body.secondsLeft) || 0,
      quietSeconds: Math.min(300,Math.max(0,Number(body.quietSeconds)||0)),
      language: body.language === 'hi' ? 'hi' : 'en',
      ...(await personaArgs()),
    });

    if (result.fallback) {
      state.lastError = {
        at: new Date().toISOString(),
        reason: result.reason,
        detail: String(result.detail || '').slice(0, 300),
        attempts: result.attempts,
      };
      return fallback(result.reason, result.attempts);
    }
    stats().aiReplies++;
    recordResult({ customerId: customer.id, outcome: 'ai', attempts: result.attempts, model: result.model, retry: body.retry === true, opening: body.opening === true });
    // typingMs is a timing hint the app waits on; it is never shown to the customer.
    const sync = body.sessionV3 === true ? sessions.save(snapshot,result.affinity) : {};
    return res.status(200).json({ success: true, ...sync, reply: result.reply, allowIdle: result.allowIdle === true, typingMs: typingMsFor(result.reply, config.typing) });
  }));

  // Admin: current config + live status.
  app.get('/api/admin/free-bot-chat/ai', requireAdmin, h(async (req, res) => {
    const config = await loadConfig();
    const blocks = [];
    for (const [model] of state.modelBlocks) {
      if (isBlocked(model)) {
        const b = state.modelBlocks.get(model);
        blocks.push({ model, reason: b.reason, until: new Date(b.until).toISOString() });
      }
    }
    return res.json({
      success: true,
      config,
      defaults: { instructions: DEFAULT_INSTRUCTIONS, models: DEFAULTS.models, typing: DEFAULTS.typing },
      status: {
        apiKeyConfigured: !!(process.env.GEMINI_API_KEY || CONSULT_KEY() || PRODUCT_KEY() || STARTUP_KEY() || WASTEEE006_KEY() || PRIYA_KEY() || KRISH_KEY()),
        freeKeyConfigured: !!process.env.GEMINI_API_KEY,
        consultKeyConfigured: !!CONSULT_KEY(),
        productKeyConfigured: !!PRODUCT_KEY(),
        startupKeyConfigured: !!STARTUP_KEY(),
        wasteee006KeyConfigured: !!WASTEEE006_KEY(),
        priyaKeyConfigured: !!PRIYA_KEY(),
        krishKeyConfigured: !!KRISH_KEY(),
        today: { day: stats() && state.statsDay, ...state.stats },
        modelBlocks: blocks,
        lastError: state.lastError,
      },
    });
  }));

  app.put('/api/admin/free-bot-chat/ai', requireAdmin, h(async (req, res) => {
    const b = req.body || {};
    const instructions = typeof b.instructions === 'string' ? b.instructions : '';
    if (instructions.length > MAX_INSTRUCTIONS_CHARS) {
      return res.status(400).json({ success: false, message: `Instructions are too long (max ${MAX_INSTRUCTIONS_CHARS} characters).` });
    }
    const raw = Array.isArray(b.models) ? b.models : [];
    const bad = raw.find((m) => typeof m !== 'string' || !MODEL_NAME_RE.test(m.trim()));
    if (bad !== undefined) {
      return res.status(400).json({ success: false, message: `"${bad}" is not a valid model name (letters, numbers, dots and dashes only).` });
    }
    const models = cleanModels(raw);
    if (!models.length) {
      return res.status(400).json({ success: false, message: 'Add at least one model.' });
    }
    if (raw.length > MAX_MODELS) {
      return res.status(400).json({ success: false, message: `At most ${MAX_MODELS} models.` });
    }
    const value = {
      enabled: b.enabled === true,
      instructions: instructions.trim() || DEFAULT_INSTRUCTIONS,
      models,
      sendProfile: b.sendProfile === true,
      temperature: Math.min(1.5, Math.max(0, Number(b.temperature) || DEFAULTS.temperature)),
      typing: cleanTyping(b.typing),
    };
    const { error } = await db
      .from('app_settings')
      .upsert({ key: SETTINGS_KEY, value: JSON.stringify(value), updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw error;
    return res.json({ success: true, config: value });
  }));

  // Admin: try the UNSAVED form against Gemini. Uses a sample profile, never a
  // real customer's. With `model` it tests that one model and ignores its block,
  // so the admin sees the real error; without it, the whole list is walked
  // exactly as a customer's request would be.
  app.post('/api/admin/free-bot-chat/ai/test', requireAdmin, h(async (req, res) => {
    const b = req.body || {};
    const saved = await loadConfig();
    const listed = cleanModels(b.models);
    const single = typeof b.model === 'string' && MODEL_NAME_RE.test(b.model.trim()) ? b.model.trim() : null;
    // "Test <key> only": just that key, ignoring its current blocks so the admin sees
    // Google's real answer for it. Anything not in this list is ignored and the full
    // chain runs, so an unknown value can never silently narrow the test to one key.
    const TESTABLE_TIERS = ['consult', 'product', 'startup', 'wasteee006', 'priya'];
    const onlyTier = TESTABLE_TIERS.includes(b.keyTier) ? b.keyTier : null;
    const config = {
      ...saved,
      instructions: typeof b.instructions === 'string' && b.instructions.trim() ? b.instructions.slice(0, MAX_INSTRUCTIONS_CHARS) : saved.instructions,
      models: listed.length ? listed : saved.models,
      sendProfile: b.sendProfile === true,
    };
    const sampleCustomer = {
      name: 'Rahul', gender: 'male', dob: '1995-08-14', time_of_birth: '06:30:00', place_of_birth: 'Jaipur, Rajasthan',
    };
    const startedAt = Date.now();
    const result = await generate({
      config,
      customer: sampleCustomer,
      history: Array.isArray(b.history) ? b.history : [],
      opening: b.opening === true,
      secondsLeft: Number(b.secondsLeft) || 240,
      language: b.language === 'hi' ? 'hi' : 'en',
      ...(await personaArgs()),
      models: single ? [single] : config.models,
      ignoreBlocks: !!single || !!onlyTier,
      onlyTier,
    });
    const typing = cleanTyping(b.typing || saved.typing);
    return res.json({
      success: true,
      ...result,
      ms: Date.now() - startedAt,
      ...(result.reply ? { typingMs: typingMsFor(result.reply, typing) } : {}),
    });
  }));

  // Admin: which models this key can actually call, straight from Google, so
  // the list is not built from guessed names.
  app.get('/api/admin/free-bot-chat/ai/models', requireAdmin, h(async (req, res) => {
    // Any configured key can list models; they all see the same catalogue.
    const key = process.env.GEMINI_API_KEY || CONSULT_KEY() || PRODUCT_KEY() || STARTUP_KEY() || WASTEEE006_KEY() || PRIYA_KEY() || KRISH_KEY();
    if (!key) return res.status(400).json({ success: false, message: 'No Gemini key is set on the server (GEMINI_API_KEY, GEMINI_API_KEY_CONSULT, GEMINI_API_KEY_PRODUCT, GEMINI_API_KEY_STARTUP, GEMINI_API_KEY_WASTEEE006, GEMINI_API_KEY_PRIYA or GEMINI_API_KEY_KRISH).' });
    const found = [];
    let pageToken;
    for (let page = 0; page < 10; page++) {
      const { data } = await axios.get(GEMINI_BASE, {
        headers: { 'x-goog-api-key': key },
        params: { pageSize: 1000, ...(pageToken ? { pageToken } : {}) },
        timeout: 15000,
      });
      for (const m of data.models || []) {
        if (!(m.supportedGenerationMethods || []).includes('generateContent')) continue;
        const name = String(m.name || '').replace(/^models\//, '');
        // Image, audio, embedding and robotics models cannot hold a text chat.
        if (/(image|tts|audio|embedding|robotics|live|transcribe|omni|computer-use)/i.test(name)) continue;
        found.push({ name, displayName: m.displayName || name, outputTokenLimit: m.outputTokenLimit || null });
      }
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
    found.sort((a, b) => a.name.localeCompare(b.name));
    return res.json({ success: true, models: found });
  }));
};

/**
 * Read-only snapshot of today's in-memory AI counters, for the free-chat Bird Eye
 * (src/birdEyeFreeChatRoutes.js). Same numbers GET /api/admin/free-bot-chat/ai reports,
 * without the config. Per process and reset at IST midnight / on restart — production
 * runs one pm2 fork, so this is the whole picture there.
 */
module.exports.liveStatus = function liveStatus() {
  const s = stats();
  const blocks = [];
  for (const [model] of state.modelBlocks) {
    if (isBlocked(model)) {
      const b = state.modelBlocks.get(model);
      blocks.push({ model, reason: b.reason, until: new Date(b.until).toISOString() });
    }
  }
  return {
    day: state.statsDay,
    aiReplies: s.aiReplies,
    // Replies that came from a later key/model after an earlier one failed: each is
    // a customer who would have been sent to the scripted chat before 2026-12-04.
    rescued: s.rescued || 0,
    sessions: { ...s.sessions },
    fallbacks: { ...s.fallbacks },
    byModel: JSON.parse(JSON.stringify(s.byModel)),
    modelBlocks: blocks,
    lastError: state.lastError ? { at: state.lastError.at, reason: state.lastError.reason } : null,
  };
};
module.exports.loadConfig = loadConfig;
// For scripts/freeChatFailoverCheck.js only.
module.exports._test = { generate, attemptPlan, state, PER_MODEL_TIMEOUT_MS, REQUEST_BUDGET_MS };
