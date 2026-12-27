// Local fallback for the free chat: answer what is knowable, even without AI.
export const getOpeningMessage = () => 'namaste ji\nhaan ji bataye kya dekhna hai';
const safety = /\b(?:kill myself|end my life|hurt myself|self[- ]harm|suicid(?:e|al)|want to die|mujhe marna hai|khud\s*kushi|jaan deni hai|jaan de d[uou]+nga|jaan le lega|maar dega|he hit me|she hit me|threatened to kill)\b|आत्महत्या|खुदकुशी|मरना चाहता|मरना चाहती|जान से मार/iu;
const identity = /\b(?:are you (?:an? )?(?:ai|bot|human|real)|(?:ai|bot|human) ho|real (?:astrologer|pandit) ho)\b|असली (?:पंडित|ज्योतिषी)/iu;
const chart = /\b(?:lagna|ascendant|dasha|d9|d10|birth chart|kundli|kundali)\b|लग्न|कुंडली|दशा/iu;
const verify = /\b(?:kisi\s+aur|dhokha|dhoka|cheat\w*|loyal|affair|third\s*party|feelings|does (?:he|she) love)\b|धोखा/iu;
const consequential = /\b(?:medicine|medication|treatment|dose|pregnan\w*|lawsuit|invest in|take a loan|dawai|dawa|ilaaj)\b|दवा|इलाज|गर्भ/iu;
const timing = /\b(?:kab|when|how long|kitna time|kitne din)\b|कब/iu;
const remedy = /\b(?:upa+a?y|mantra|remedy)\b|उपाय|मंत्र/iu;
const ceremony = /radhe radhe 11 baar|om namah shivaya 11 baar|surya ko jal/iu;
const greet = /^(?:hi+|hello+|hey+|namaste|namaskar|ji|ok+|hmm+)[.!?\s]*$/iu;
const shortFollowUp = /^(?:haan|han|ha|ji|yes|no|nhi|nahi|aur|phir|then|pakka|kab|kaise|kitna time)[.!?\s]*$/iu;
const topicChecks = [
  ['marriage', /\b(?:shaadi|shadi|marriage|vivah|sasural)\b|शादी|विवाह/iu],
  ['job', /\b(?:job|naukri|exam|career|interview|upsc|ssc|cgl|tier|selection|result)\b|परीक्षा|नौकरी/iu],
  ['money', /\b(?:karza|money|paisa|payment|business|debt|vyapar)\b|पैसा|व्यापार/iu],
  ['love', /\b(?:ex|breakup|partner|love|pyaar|wapas|boyfriend|girlfriend|bf|gf|block(?:ed)?|unblock|no[- ]contact|baat band|relationship)\b|प्यार|वापस/iu],
  ['family', /\b(?:parents|family|ghar|jhagda)\b|परिवार/iu],
];
const topicFor = (s) => topicChecks.find(([, pattern]) => pattern.test(s))?.[0];
const topicQuestions = {
  marriage: 'abhi koi rishta chal rha hai?',
  job: 'kis line me job dekh rhe ho?',
  money: 'paisa atka hai ya income ki baat hai?',
  love: 'abhi baat hoti hai dono ki?',
  family: 'ghar pe kis baat ko leke dikkat hai?',
};
const topicTiming = {
  marriage: 'shaadi ka time bina kundli dekhe nhi bata sakte ji',
  job: 'job kab lagegi, abhi date batana mushkil hai ji',
  money: 'paise kab milenge ye abhi tay nhi hai ji',
  love: 'wo kab baat karenge ye pakka nhi keh sakte ji',
  family: 'ghar pe kab baat banegi ye abhi kehna mushkil hai',
};
const interval = /\b(?:\d+|ek|do|teen|char|chaar|one|two|three)\s*(?:din|haftey?|mahin[aeo]|saal|days?|weeks?|months?|years?)\b|\b(?:kal|aaj|yesterday|today)\b/iu;
const blocked = /\b(?:block(?:ed)?|baat band|no[- ]contact)\b/iu;
const exam = /\b(?:ssc|cgl|upsc|exam|tier|pariksha)\b|परीक्षा/iu;
const yes = /^(?:haan|ha|han|yes|ji)(?: ji)?[.!\s]*$/iu;
const no = /^(?:no|nhi|nahi|nhi ji|nahi ji)[.!\s]*$/iu;
function blocks(history) {
  const result = [];
  for (const m of history || []) {
    if (!m || m.holding || typeof m.message !== 'string' || !m.message.trim()) continue;
    const who = m.sender === 'me' ? 'me' : 'bot';
    const last = result[result.length - 1];
    if (last?.who === who) last.parts.push(m.message.trim());
    else result.push({ who, parts: [m.message.trim()] });
  }
  return result;
}
export function getOfflineFreeChatReply(history) {
  const turns = blocks(history);
  const current = turns[turns.length - 1];
  const latest = current?.who === 'me' ? current.parts.join(' ') : '';
  const prior = turns.slice(0, -1).filter((t) => t.who === 'me').reverse().map((t) => t.parts.join(' '));
  const lastBot = turns[turns.length - 2]?.parts.join('\n') || '';
  const follow = shortFollowUp.test(latest) || interval.test(latest) || remedy.test(latest) || yes.test(latest) || no.test(latest);
  const previous = prior.find(topicFor);
  const topic = topicFor(latest) || (follow && previous && topicFor(previous));
  const context = [latest, follow && previous].filter(Boolean).join(' ');
  const alreadyAsked = (question) => turns.some((t) => t.who === 'bot' && t.parts.join('\n').includes(question));
  if (safety.test(latest)) return 'abhi aapki safety sabse pehle hai\nagar turant khatra hai, local emergency help ko call karein\nho sake toh kisi trusted insaan ko abhi paas bulayein';
  if (identity.test(latest)) return 'main Astrowani ka AI assistant hu';
  if (consequential.test(latest)) return 'ye faisla astrology se nhi karna chahiye\nis baare me qualified professional se baat karein';
  if (/\b(?:message|msg|call|contact|baat) mat (?:kar|kr)/iu.test([latest,...prior.slice(0,3)].join(' ')) &&
      /\b(?:number|msg|message|call|contact|baat|wapas)\b/iu.test(latest)) return 'unhone mana kiya hai ji, abhi contact mat krna';
  if (/\b(?:jhagda|ladai|fight)\b/iu.test(latest) && previous && topicFor(previous) === 'love' && !/ghar|family/iu.test(latest)) {
    return 'jhagda hua tha ji, usse breakup pakka nhi maan skte';
  }
  if (/\b(?:doubt|shak|online)\b/iu.test(latest) && prior.some(t=>verify.test(t))) return 'sirf shak se dhokha maan lena sahi nhi hoga ji';
  if (verify.test(latest)) {
    if (/feelings|does (?:he|she) love/iu.test(latest)) return 'wo kya feel karte hain ye unhi se pata chalega ji';
    if (/\bloyal\b/iu.test(latest)) return 'loyal hain ya nhi, kundli se ye pakka nhi keh sakte ji';
    const check = 'kuch dekha hai aapne ya doubt hai?';
    return alreadyAsked(check) || prior.some(t=>/doubt|shak|online/iu.test(t)) || /\b(?:doubt|shak|dekha|proof|messages?)\b/iu.test(latest)
      ? 'isse kisi aur ka hona confirm nhi hota ji'
      : 'ye baat pakki nhi keh sakte ji\n' + check;
  }
  if (remedy.test(latest) && !/\b(?:mat|nhi|nahi|no|don't)\b|नहीं/iu.test(latest)) {
    if (turns.some((t) => t.who === 'bot' && ceremony.test(t.parts.join(' ')))) return 'jo prarthna batayi thi wo optional hai\nisse result ki guarantee nhi hoti';
    const ritual = topic === 'love' ? 'shukravar ko radhe radhe 11 baar bol sakte ho'
      : topic === 'job' || topic === 'money' ? 'suryoday pe surya ko jal chadha sakte ho'
      : 'somvar ko om namah shivaya 11 baar bol sakte ho';
    return 'agar aapki shraddha ho, ek chhoti si prarthna\n' + ritual;
  }
  if (chart.test(latest)) return 'abhi kundli ki details mere paas nhi hain ji';
  if (/^(?:thanks|thank you|shukriya|bye|ok+|theek hai)(?: ji)?[.!\s]*$/iu.test(latest)) return 'ji 🙏';

  // A brief answer belongs to the question we actually asked. Do not infer a
  // pending result, a disagreement, or a breakup from the topic alone.
  if (lastBot.includes('kuch dekha hai') && /\b(?:doubt|shak|nhi|nahi|no)\b/iu.test(latest)) {
    return 'sirf shak se dhokha kehna sahi nhi hoga ji';
  }
  if (lastBot.includes(topicQuestions.love)) {
    if (yes.test(latest)) return 'acha, last baat kab hui?';
    if (no.test(latest)) return 'kab se baat band hai?';
  }
  if (lastBot.includes(topicQuestions.marriage)) {
    if (yes.test(latest)) return 'dono ghar pe baat hui hai?';
    if (no.test(latest)) return 'acha ji, love marriage ka pooch rhe ho ya arrange ka?';
  }
  if (!latest || greet.test(latest)) return lastBot ? 'haan ji boliye' : getOpeningMessage();
  if (interval.test(latest) && /kab se baat band|block kab|last baat kab/iu.test(lastBot)) {
    return 'uske pehle koi jhagda hua tha?';
  }
  if (previous && topicFor(previous)==='money' && /payment|client/iu.test(previous) &&
      /date|pakka|nhi aaya|nahi aaya/iu.test(latest) && (!topic || topic==='money')) {
    return 'client ki payment ka din pakka nhi bata skte ji';
  }
  if (topic && timing.test(latest) && !alreadyAsked(topicTiming[topic])) return topicTiming[topic];
  if (topic === 'love' && blocked.test(context)) {
    const q = interval.test(context) ? 'uske pehle koi jhagda hua tha?' : 'kab se baat band hai?';
    if (!alreadyAsked(q) && !/jhagda|fight/iu.test(context)) return q;
    return 'wapas baat hogi ya nhi, itna pakka nhi keh sakte ji';
  }
  if (topic === 'job') {
    if (/\b(?:selection|select|result)\b/iu.test(context)) return 'selection ka pakka jawab result se hi milega ji';
    if (exam.test(context)) {
      const q = 'abhi kaunsa stage chal rha hai?';
      if (!alreadyAsked(q) && !/tier|round|stage/iu.test(context)) return q;
      return 'exam ka result pehle se pakka nhi bata sakte ji';
    }
    if (/interview/iu.test(context)) {
      const q = 'interview ho gya ya abhi hona hai?';
      if (!alreadyAsked(q) && !/ho (?:gya|gaya)|diya|hua|done|clear|baaki|pending/iu.test(context)) return q;
      return 'interview ke baad koi update mila?';
    }
  }
  if (topic && !alreadyAsked(topicQuestions[topic])) return topicQuestions[topic];
  if (topic && !alreadyAsked(topicTiming[topic])) return topicTiming[topic];
  return 'acha ji, thoda aur bataye';
}
