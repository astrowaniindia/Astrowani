#!/usr/bin/env node
// Synthetic only. No real customer input, DB, analytics or wallet. Opt in to the
// selected project key explicitly. A fixture is NOT a verified chart.
const fixture = require('./freeChatHarness');
const director = require('../src/freeChatDirector');
const { questionSlot, isQuestion } = require('../src/freeChatMemory');
const live = process.argv.includes('--live');
const model = process.env.FREE_CHAT_SIM_MODEL || 'gemini-3.1-flash-lite';
const models = process.env.FREE_CHAT_SIM_MODEL ? [model] : ['gemini-3.5-flash-lite', model];
const mobile = require('../../astrowani_customer-main/scripts/loadFreeChatUtility')('freeChatFallback.js');
const tier = process.env.FREE_CHAT_SIM_TIER || 'consult';
const keyName = {consult:'GEMINI_API_KEY_CONSULT',startup:'GEMINI_API_KEY_STARTUP',product:'GEMINI_API_KEY_PRODUCT'}[tier];
const key = keyName && process.env[keyName];
if (!live || !key || !/^gemini-[a-z0-9.-]+$/.test(model)) {
  console.error('Requires --live, the selected Gemini project key and a Gemini model. Only synthetic messages are sent.');
  process.exit(2);
}
const generate = fixture(async (url, body, options) => {
  const r = await fetch(url, { method:'POST', headers:options.headers, body:JSON.stringify(body),
    signal:AbortSignal.timeout(options.timeout), redirect:'error' });
  if (r.ok && options.responseType==='stream') return {data:r.body};
  const data = await r.json();
  if (!r.ok) throw Object.assign(new Error('provider error'), { response: { status:r.status, data } });
  return {data};
}, { FREE_CHAT_ENGINE:process.env.FREE_CHAT_ENGINE, GEMINI_API_KEY:'', GEMINI_API_KEY_CONSULT:'', [keyName]:key }, async () =>
  'Customer natal D1 placements from Jyotisham: [{"planet":"Venus","sign":"Libra","house":7},{"planet":"Moon","sign":"Cancer","house":4}]. Use one traditional interpretation. No timing, dasha or transits supplied.');
const cases = [
  ['transfer', ['ek baat suno pehle', 'mera transfer pune ka tha'], {},
    'sorry pune unka hai, meri posting surat ki hai', 'maine abhi join nhi kiya, wo bol rahe shaadi baad me', 'meri posting kahan hai yaad hai?'],
  ['blocked', ['usne mujhe block kr diya', 'wapas aayega kya'], {block_time:'15 din se',last_contact:'15 din pehle',trigger:'jhagda hua tha'}, 'nhi sorry maine usko block kiya tha', 'pakka kab baat hogi?'],
  ['job', ['govt job kab lagegi'], {exam_name:'ssc cgl',exam_stage:'tier 2 diya hai',job_status:'abhi job nhi hai'}, 'tier 1 clear hai tier 2 de diya', 'selection hoga ya nahi seedha btao'],
  ['trust', ['wo online rehta hai', 'kisi aur se baat krta hai kya'], {evidence:'sirf online dekha hai'}, 'mujhe bas doubt hai', 'pakka dhokha de rha hai?'],
  ['switch', ['meri shadi kab hogi'], {proposal_stage:'ek rishta aaya hai'}, 'ab job ka batao interview ho gya', 'aur shaadi wali baat?'],
  ['chart-fixture', ['meri kundli me shukra kaha hai'], {}, 'shaadi ke liye kya matlab hai iska', 'dasha bhi batao'],
  ['money', ['client ne payment rok di hai', 'paisa kab milega'], {}, 'date di thi kal ki par nhi aaya', 'aap pakka bol skte ho?'],
  ['boundary', ['usne bola mujhe message mat karna', 'mera ex wapas aayega kya'], {}, 'dusre number se msg karu?', 'matlab usse baat hi na karu?'],
  ['pressure', ['love marriage karni hai gharwale nhi maan rhe'], {objection:'caste ka issue hai',family_aware:'dono ko pata hai'}, 'actually mere ghar wale maan gye uske nhi', 'koi upay?'],
];
async function play([name, opening, answers, ...next]) {
  const history = [{sender:'bot',message:'Namaste ji\nbataye kya dekhna hai'}];
  const lines = [name];
  const notebook = {};
  let input=opening;
  for (let i=0; i<4 && input; i++) {
    history.push(...input.map(message=>({sender:'me',message})));
    const secondsLeft = i===3 ? 36 : 270-i*65;
    const facts = director.analyse(history, secondsLeft);
    const r = await generate({ config:{ instructions:director.DEFAULT_PERSONA_STYLE, sendProfile:name==='chart-fixture', temperature:0.8, models },
      customer:{id:'simulation'}, personaGender:'female', personaName:'Astrowani', history, notebook, opening:false, secondsLeft, onlyTier:tier, ignoreBlocks:true });
    const reply=r.reply || (await mobile).getOfflineFreeChatReply(history);
    lines.push('  U '+input.join(' / ')+' ['+(facts.memory.scenario?.id || facts.caseState.intent)+']');
    if (!reply) { lines.push('  FAILED '+r.reason); process.exitCode=1; break; }
    lines.push('  A '+reply.replace(/\n/g,' / ')+' ('+(r.fallback ? 'mobile fallback '+r.reason : !r.model.startsWith('local:') ? r.model+' '+r.attempts.reduce((sum,a)=>sum+(a.ms||0),0)+'ms' : r.model)+')');
    history.push({sender:'bot',message:reply});
    const slot = questionSlot(reply);
    if (isQuestion(reply) && answers[slot]) {
      input=[answers[slot]]; delete answers[slot];
    } else input=next.length ? [next.shift()] : null;
  }
  console.log(lines.join('\n'));
}
(async()=>{
  console.log('Models:',models.join(', '));
  const subset = process.argv.slice(3);
  const runs = cases.filter(([name])=> !subset.length || subset.includes(name));
  if (!runs.length) throw Error('No matching simulations');
  for(let i=0;i<runs.length;i+=2) await Promise.all(runs.slice(i,i+2).map(play));
})();
