// Read-only case routing. Classify the message, not the person.
// Keep raw customer text in chat history; only compact tags reach the system prompt.
const INTENTS = {
  safety: 'Do not use astrology, remedy, or engagement tactics. Address the immediate safety concern first and encourage real-world support appropriate to the situation.',
  identity: 'Be explicit that you are Astrowani’s AI astrology assistant, not a human astrologer. Answer the question without hedging.',
  concept: 'Explain what the concept means in Vedic tradition, not as a verified effect or a personal chart reading.',
  acknowledgement: 'Treat this as an acknowledgement, not a new question. Do not restart or repeat the last question.',
  chart: 'Use only the supplied chart fields. For a missing field say plainly that detail is unavailable here. Never improvise a placement, dasha, degree, or reading.',
  consequential: 'Do not advise a medical, legal, or financial decision through astrology. Address the question plainly and point to appropriate qualified help if needed.',
  remedy: 'If appropriate, offer one short optional devotional practice in full. Never claim it changes an outcome or a person.',
  timing: 'Answer the timing question directly. Separate a pending step from a prediction. No invented date or timeframe.',
  verify: 'Name the reported event if relevant. Do not read silence as the worst outcome or confirm infidelity, private thoughts, or hidden behavior.',
  decision: 'When someone is torn, reflect the real tradeoff gently. Stay in a consultation voice; no unsolicited checklist, career coaching, or decision for them.',
  outcome: 'Give a specific interpretation tied to their question. Separate possibility from certainty.',
  follow_up: 'Resolve the short follow-up using the last relevant question. If still ambiguous, ask one short clarifier.',
  clarify: 'Ask one specific question to find out what they want answered. Do not invent a topic.',
  respond: 'Reply to the latest point without assuming a missing question or adding a pitch.',
  intake: 'Ask for their question directly.',
  idle: 'Acknowledge the pause only if needed. No invented insights, suspense, or new remedy.',
};
const SAFETY = /\b(?:kill myself|end my life|hurt myself|self[- ]harm|suicid(?:e|al)|want to die|mujhe marna hai|khudkushi|jaan deni hai|jaan de d[uou]+nga|jaan le lega|maar dega|he hit me|she hit me|threatened to kill)\b|आत्महत्या|खुदकुशी|मरना चाहता|मरना चाहती|जान से मार/u;
const IDENTITY = /\b(?:are you (?:an? )?(?:ai|bot|human|real)|(?:ai|bot|human) ho|real (?:astrologer|pandit) ho)\b|असली (?:पंडित|ज्योतिषी)/u;
const CHART = /\b(?:rashi|raashi|nakshatra|lagna|ascendant|dasha|d9|d10|navamsa|birth chart|kundli|kundali|placement|kaunsa grah)\b|राशि|लग्न|कुंडली|दशा/u;
const CONCEPT = /\b(?:what is|explain)\b.*\b(?:sade\s*sati|manglik|dasha|lagna|kundli|rashi|nakshatra)\b|\b(?:sade\s*sati|manglik|dasha|lagna|kundli|rashi|nakshatra)\b.*\b(?:matlab|kya hot[ai])\b/u;
const ACK = /^(?:haan|ha|han|yes|nhi|nahi|no|acha|achha|accha|theek|thik|hmm|okk?|ji|thank(?:s| you)|shukriya)[.!?\s]*$/u;
const NON_URGENT = /\b(?:don't want to die|do not want to die|not suicidal|no longer suicidal|marna nahi hai)\b/u;
const CONSEQUENTIAL = /\b(?:medicine|medication|treatment|dose|abort(?:ion)?|pregnan\w*|lawsuit|file a case|invest in|take a loan|sign (?:the|this) contract|dawai|dawa|ilaaj)\b|दवा|इलाज|गर्भ/u;
const TIMING = /(?:\b(?:kab|when|kitna time|kitne din|kitne mahine|which month|how long|timeframe|kis mahine)\b|कब|कितने दिन)/u;
const VERIFY = /\b(?:cheat\w*|affair|kisi\s+aur|third\s*party|loyal|dhokha|dhoka|soft corner|pyar karta|pyaar karta|pyar krta|feelings|does (?:he|she) love|what (?:is|does) (?:he|she) (?:think|feel)\w*)\b|धोखा|प्यार करता/u;
const DECISION = /\b(?:should i|kya kar(?:u|oon)|karu ya|choose|faisla|decide|switch karu)\b|क्या करूँ|क्या करूं/u;
const OUTCOME = /\b(?:hoga|hogi|milega|milegi|aayega|aayegi|will i|will (?:he|she|they)|chance|possible|niklega|niklegi|selection)\b|होगा|होगी|मिलेगा|आएगा/u;
const FOLLOW_UP = /^(?:haan|han|ha|ji|yes|no|nhi|nahi|aur|phir|then|uska kya|pakka|kab|kaise|kitna time)[.!?\s]*$/u;
const QUESTION = /[?？]|\b(?:kya|why|how|what|which|kitn[aei]|kaise|kyu[nm]?)\b|क्या|कैसे|क्यों/u;
const EVIDENCE_RULES = {
  no_contact: /\b(?:blocked me|block(?:ed)? hu\w*|block (?:kiya|kar diya)|no[- ]contact|(?:reply|baat|call) (?:nhi|nahi) (?:aaya|hui|ho rhi|kiya|kar rha))\b|बात नहीं हुई/u,
  contact: /\b(?:reply aaya|msg aaya|message kiya|baat hui|called me)\b|बात हुई/u,
  family_resistance: /\b(?:parents|gharwale|ghar wale|family) (?:nhi|nahi) maan\w*\b|घरवाले नहीं मान/u,
  exam_setback: /\b(?:fail(?:ed)?|reject(?:ed)?|clear (?:nhi|nahi) hua)\b|फेल/u,
  interview_done: /\b(?:interview (?:ho gaya|diya)|(?:had|finished) (?:my |an )?interview)\b|इंटरव्यू हो गया/u,
  money_due: /\b(?:paisa fasa|paisa atka|owe(?:s|d)? me|karza)\b|पैसा अटका/u,
};
const SUSPECT = /\b(?:doubt|shak|lagta hai|shayad|maybe|i think|suspect|pata nahi)\b|शक|शायद/u;
const CORRECTING = /\b(?:actually|correction|mera matlab|matlab ye|(?:nahi|nhi|no)[, ]+maine|sorry|galat samjhe|i meant|nahi,|nhi,)\b|मेरा मतलब/u;
const first = (rules, s) => rules.find(([, rx]) => rx.test(s))?.[0] || null;
const intake = (s) => /^(?:hi+|hello+|hey+|namaste|namaskar|ji|ok+|hmm+)[.!?\s]*$/u.test(s);
function analyseCase({ blocks, stage, topic, asksRemedy, quietSeconds, timesAsked, lastBotHadQ, memory, secondsLeft }) {
  const userBlocks = blocks.filter((b) => b.who === 'me');
  const current = blocks.at(-1)?.who === 'me' ? userBlocks.at(-1) : null;
  const lower = (b) => b?.lines.join(' ').toLowerCase().trim() || '';
  const latest = lower(current);
  const prior = (current ? userBlocks.slice(0, -1) : userBlocks).slice(-3);
  const brief = FOLLOW_UP.test(latest);
  const context = brief ? prior.map(lower).reverse().find((s) => s && !intake(s) && !FOLLOW_UP.test(s)) || '' : '';
  const flags = { correction: CORRECTING.test(latest), safety: SAFETY.test((latest || lower(userBlocks.at(-1))).replace(NON_URGENT, '')) };
  const intents = [
    ['identity', IDENTITY], ['consequential', CONSEQUENTIAL], ['chart', CHART], ['verify', VERIFY],
    ['decision', DECISION], ['timing', TIMING], ['outcome', OUTCOME],
  ];
  const primaryMatch = first(intents, latest);
  const previousMatch = first(intents, context);
  let intent;
  if (flags.safety) intent = 'safety';
  else if (['identity', 'consequential'].includes(primaryMatch)) intent = primaryMatch;
  else if (asksRemedy && !['verify', 'chart'].includes(primaryMatch)) intent = 'remedy';
  else if (memory?.answeredSlot && !primaryMatch) intent = 'respond';
  else if (brief && previousMatch) intent = 'follow_up';
  else if (CONCEPT.test(latest)) intent = 'concept';
  else if (ACK.test(latest) && stage !== 'opening') intent = 'acknowledgement';
  else if (primaryMatch) intent = primaryMatch;
  else if (quietSeconds > 0 && !latest) intent = 'idle';
  else if (stage === 'opening' || !latest || intake(latest)) intent = 'intake';
  else if (brief || (QUESTION.test(latest) && !memory?.scenario && ['family_general', 'unknown'].includes(topic))) intent = 'clarify';
  else intent = 'respond';
  const secondaryIntent = intent === 'follow_up' ? primaryMatch || previousMatch :
    (intent === 'verify' && TIMING.test(latest) ? 'timing' : null);
  // Tag user-reported evidence only. Questions and uncertainty are not facts.
  // Use the current/tethered block, not unrelated older turns; a correction wins.
  const evidence = [];
  const asserted = (current?.lines || []).join('\n').toLowerCase() + (flags.correction || !context ? '' : '\n' + context);
  for (const chunk of asserted.split(/[\n,;]+|\s+but\s+|\s+lekin\s+/u).map((s) => s.split(/\s+(?=(?:kya|kab|will)\b)/u)[0])) {
    if (SUSPECT.test(chunk) || QUESTION.test(chunk)) continue;
    for (const [label, rx] of Object.entries(EVIDENCE_RULES)) if (rx.test(chunk) && !evidence.includes(label)) evidence.push(label);
  }
  const questionBudget = (intent === 'intake' || intent === 'clarify') ? 'one_clarifier'
    : !['safety', 'identity', 'consequential', 'chart', 'verify', 'remedy', 'idle', 'concept', 'acknowledgement'].includes(intent) &&
      !lastBotHadQ && timesAsked <= 1 && secondsLeft > 25 && !flags.correction && !memory?.resume && !memory?.noContact &&
      !/\b(?:pakka|guarantee|seedha|bas bata|sirf bata|sawal mat|question mat)\b/u.test(latest) &&
      Boolean(memory?.scenario?.question) && !memory.asked.includes(memory.scenario.slot) && !memory.known.includes(memory.scenario.slot)
      ? 'one_if_needed' : 'none';
  return { intent, secondaryIntent, evidence, flags, questionBudget };
}
module.exports = { analyseCase, INTENTS };
