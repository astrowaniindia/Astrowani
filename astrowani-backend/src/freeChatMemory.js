/**
 * Rebuild the current consultation from the bounded session transcript. Keep
 * references to turns, never promote a model statement to a customer fact.
 * Nothing is written to a process-wide session store or to the database.
 */
const { SLOT_RULES, selectScenario, suggestedQuestionSlot } = require('./freeChatScenarios');

const QUESTIONS = {
  family_member: /dono ghar|kis se|kiske|kaun hai/i,
  block_time: /block.*(?:kab|kitn|when)|(?:kab|when|kitn).*block/i,
  last_contact: /last (?:baat|contact|call|msg)|(?:baat|contact|msg|call).*(?:kab|when)|(?:kab|when).*baat|आखिरी बार/i,
  trigger: /jhagd|lada[iy]|kya hua|kis baat|bina.*baat|vajah|wajah|reason|क्या हुआ/i,
  prior_pattern: /pehle bhi|pehli baar|pahle bhi|पहली बार/i,
  contact_status: /contact|baat (?:hoti|chal|band)|touch me|बात होती/i,
  relationship_duration: /kitn.*(?:relation|saal|sath|saath)|(?:relation|sath|saath).*kab se/i,
  expressed_interest: /feelings.*bata|propose|izhaar/i,
  commitment: /commit|shaadi ki baat/i,
  evidence: /dekha|doubt|shak|kaise pata/i,
  objection: /aapatti|dikkat|problem|mana.*ky|ky.*mana|aitraaz/i,
  family_aware: /ghar|family|parents|घर/i,
  proposal_interest: /aapko pasand|pasand hai aapko/i,
  proposal_stage: /rishta|sagai|engagement/i,
  exam_name: /(?:kons|kauns|kis|which).*(?:exam|paper|pariksha)|कौन सी परीक्षा/i,
  result_status: /result|nateeja|नतीजा/i,
  exam_stage: /interview|round|tier|stage|exam|paper|taiyari|इंटरव्यू/i,
  job_field: /field|sector|profile|kis.*kaam/i,
  job_status: /job|naukri|working|kaam kr|नौकरी/i,
  options: /options|dono me/i,
  business_type: /business|vyapar/i,
  money_source: /paisa|paise|payment/i,
};
const isQuestion = s => /[?？]|\b(?:kya|kab|kaun\w*|kons\w*|kaise|kitn\w*|kis\w*|kyu\w*|batao|bataye\w*|when|what|which|why|how|ya)\b|क्या|कब|कितन|कौन|कैसे/iu.test(s);
const questionSlot = s => suggestedQuestionSlot(s) || Object.keys(QUESTIONS).find(key => QUESTIONS[key].test(s)) || '';
const doubt = /\b(?:shayad|doubt|shak|lagta|pata nhi|maybe|think|suspect|agar|if)\b|शायद|शक/iu;
const ask = /\b(?:kab|kya|will|when|how|hoga|hogi|aayega|aayegi|batao|milega|milegi|lagegi|possible)\b|[?？]|क्या|कब/iu;
const filler = /^(?:(?:hi+|hello|namaste|sir|ji|ok+|thanks|thank you|hmm+|acha|achha|thik|theek|dhanyawad|bye)[!.\s]*)+$/iu;
const sameTopic = (a, b) => a === b || (['love','betrayal'].includes(a) && ['love','betrayal'].includes(b));

function remember(blocks, topic, detectTopic) {
  let active = 'unknown', previous = '', lastQuestion = '', answeredSlot = '';
  let current = null, pendingGoal = null, lastGoal = null, priorGoal = null, priorReading = null;
  const asked = new Set(), sources = new Map(), customer = [];
  for (const block of blocks) {
    const text = block.lines.join(' ').toLowerCase();
    if (block.who === 'bot') {
      if (sameTopic(active, topic)) {
        lastQuestion = block.lines.findLast(isQuestion) || '';
        const slot = questionSlot(lastQuestion);
        if (slot) asked.add(slot);
        if (!lastQuestion && text.length > 12 && !/bataye|namaste|check kr|1 min/i.test(text)) {
          priorReading = block;
          pendingGoal = null;
        }
      }
      continue;
    }
    const detected = detectTopic(block.lines.map(message => ({ sender:'me', message })));
    previous = active;
    if (detected !== 'unknown' && !(detected === 'family_general' && active !== 'unknown' && topic !== 'family_general')) active = detected;
    if (!sameTopic(active, topic)) { lastQuestion = ''; continue; }
    current = block;
    customer.push(text);
    const slot = questionSlot(lastQuestion);
    answeredSlot = slot && !filler.test(text) && !doubt.test(text) && !/^(?:kab|pakka|aur|phir|kaise)\b/iu.test(text) &&
      (!ask.test(text) || /^(?:haan|nhi|nahi|yes|no|\d+)\b/i.test(text)) ? slot : '';
    if (answeredSlot) sources.set(slot, block);
    lastQuestion = '';
    for (const line of block.lines) {
      for (const chunk of line.toLowerCase().split(/[,;]|\b(?:but|lekin|par ab)\b/u)) {
        const statement = chunk.trim().split(/\s+(?=(?:kya|kab|will|when)\b)/u)[0];
        if (!statement || doubt.test(statement) || ask.test(statement)) continue;
        for (const [key, rule] of Object.entries(SLOT_RULES)) {
          if (rule.test(statement)) sources.set(key, block);
        }
      }
    }
    if (ask.test(text) && text.split(/\s+/).length > 1 && !/^(?:pakka|phir|aur|kab tak)\b/u.test(text)) {
      priorGoal = lastGoal;
      lastGoal = pendingGoal = block;
    }
  }
  const latest = blocks.at(-1)?.who === 'me' ? customer.at(-1) || '' : '';
  const known = [...sources.keys()];
  const scenario = selectScenario({ topic, latest: latest || customer.at(-1) || '', context: customer.slice(-6, -1).join('\n'), known: [...new Set([...known, ...asked])] });
  const noContact = topic === 'love' && customer.some(text =>
    /\b(?:message|msg|call|contact|baat) (?:mat (?:kar|kr)|karne se mana|krne se mana)|don.t (?:contact|message|call) me|मैसेज मत/iu.test(text));
  const anchors = new Set([priorGoal, lastGoal, priorReading, ...sources.values()].filter(Boolean));
  return {
    known, noContact, asked: [...asked], answeredSlot: latest ? answeredSlot : '',
    returning: previous !== 'unknown' && !sameTopic(previous, topic) && customer.length > 1,
    resume: Boolean(latest && pendingGoal && current !== pendingGoal),
    scenario, anchors: blocks.filter(b => anchors.has(b)).slice(-7).flatMap(b => b.indices.slice(-3)).slice(-12),
  };
}
module.exports = { remember, isQuestion, questionSlot };
