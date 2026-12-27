// Narrow, reviewed continuations for short answers where a model was prone to
// inventing context. Chart readings and open-ended turns stay with the model.
function localContinuation(facts) {
  const { memory, caseState, pending, stage, secondsLeft } = facts;
  const { scenario, answeredSlot, known, asked } = memory;
  const line = pending.join(' ').toLowerCase().trim();
  if (memory.noContact && !/[^\x00-\x7F]/u.test(line) && ['respond','decision','timing','outcome','clarify'].includes(caseState.intent) &&
      /\b(?:dusre|doosre|dusra|another|other|naye|new) (?:number|account|id)|\b(?:msg|message|call|contact) (?:karu|kru|karun|kare)\b/u.test(line)) {
    return 'nhi ji, unhone mana kiya hai toh dusre number se bhi msg mat krna';
  }
  if (memory.returning && facts.topic === 'marriage' && known.includes('proposal_stage') &&
      asked.includes('proposal_interest') && !known.includes('proposal_interest') &&
      /^(?:aur |ab )?(?:sha+di|marriage)(?: wali baat| ka batao| ka kya)?[ ?.]*$/u.test(line)) {
    return 'haan ji us rishte ki baat kr rhe the\naapki taraf se haan hai ya abhi soch rhe ho?';
  }
  if (!scenario || memory.noContact || !line || /[^\x00-\x7F]|\b(?:aur|or|and|but|lekin|ya)\b/u.test(line) ||
      line.split(/\s+/).length > 10 || !['timing','respond','outcome'].includes(caseState.intent)) return '';
  if (caseState.questionBudget === 'one_if_needed' && ['first','checking'].includes(stage) &&
      ['blocked','competitive_exam','marriage_timing','opposition','job_search','reunion'].includes(scenario.id)) {
    return scenario.question;
  }
  if (caseState.flags.correction) {
    if (scenario.id === 'blocked' && /\bmaine (?:use |usko |usse )?block (?:kiya|kr diya|kar diya)\b/u.test(line) &&
        !/block (?:kiya|kr diya|kar diya) (?:nhi|nahi)/u.test(line)) {
      return 'acha aapne block kiya tha\nfir isse unki marzi ka pta nhi chalta ji';
    }
    if (facts.topic === 'marriage' && /mere ghar ?wale maan (?:gaye|gye|gae).{0,12}(?:uske|unke) (?:nhi|nahi)/u.test(line)) {
      return 'acha aapke ghar pe haan ho gyi\nab unki taraf se baat atki hai';
    }
    return '';
  }
  if (!answeredSlot || /[?]|\b(?:kab|kya|pakka|shayad|doubt|lagta|pata nhi)\b/u.test(line)) return '';
  const missing = slot => secondsLeft > 65 && !asked.includes(slot) && !known.includes(slot);
  if (answeredSlot === 'block_time' && /^(?:\d+|ek|do|teen|char|chaar|das) (?:din|mahine|hafte|days?|months?|weeks?)(?: se| ho gye| pehle)?[. ]*$/u.test(line)) {
    return missing('trigger') && memory.resume ? 'wapas aayenge ya nhi ye sirf block se nhi pta chalega\nus din koi jhagda hua tha?' : '';
  }
  if (answeredSlot === 'objection' && facts.topic === 'marriage' && /^(?:caste|jaat|biradari|religion)(?: ka (?:issue|problem))?(?: hai)?$/u.test(line)) {
    return missing('family_member') ? 'acha, dono ghar se mana hua hai ya ek taraf se?' : '';
  }
  if (answeredSlot === 'proposal_stage' && /^(?:ek )?rishta aaya (?:hai|h)$/u.test(line)) {
    return missing('proposal_interest') ? 'rishta aaya hai ji, date abhi kehna jaldi hoga\naapko pasand hai wo?' : '';
  }
  return '';
}
module.exports = { localContinuation };
