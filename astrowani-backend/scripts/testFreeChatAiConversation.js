const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./freeChatHarness').v3;
const user = (message) => ({ sender: 'me', message });
const bot = (message) => ({ sender: 'bot', message });
const params = (history, secondsLeft = 170) => ({
  history, secondsLeft, opening: false, language: 'en', personaName: 'Astrowani', personaGender: 'male',
  config: { instructions: '', sendProfile: false, temperature: 0.3, models: ['gemini-test'] },
});
const packet = (reply) => ({ data: { candidates: [{ content: { parts: [{ text: reply }] } }] } });

test('real generate(): split customer messages arrive together in the provider body', async () => {
  const sent = [];
  const generate = fixture(async (_url, body) => {
    sent.push(body);
    return packet('do mahine ho gaye\nwapas aayega ya nahi abhi keh nhi sakte');
  });
  const result = await generate(params([bot('Namaste ji'), bot('sawaal batayein'), user('ex'), user('2 mahine se block hu'), user('kab wapas aayega')]));
  const payload = sent[0];
  assert.match(payload.contents.at(-1).parts.at(-1).text, /timing question/);
  assert.match(payload.contents.at(-1).parts[0].text, /^ex\n2 mahine se block hu\nkab wapas aayega$/);
  assert.match(result.reply, /do mahine ho gaye/);
  assert.equal(sent.length, 1);
});
test('real generate(): provider failure preserves the same case plan on failover', async () => {
  const sent = [];
  const generate = fixture(async (_url, body, options) => {
    sent.push([body.systemInstruction.parts[0].text, options.headers['x-goog-api-key']]);
    if (sent.length === 1) throw Object.assign(new Error('busy'), { response: { status: 503 } });
    return packet('interview ho gaya, ab result baaki hai');
  });
  const result = await generate(params([user('interview ho gaya, result kab aayega')]));
  assert.equal(sent.length, 2);
  assert.equal(sent[0][0], sent[1][0]);
  assert.notEqual(sent[0][1], sent[1][1]);
  assert.match(result.reply, /result baaki/);
});
test('real generate(): identity and urgent safety do not need any model key', async () => {
  const generate = fixture(async () => { throw new Error('must not call provider'); }, {
    GEMINI_API_KEY: '', GEMINI_API_KEY_CONSULT: '',
  });
  const crisis = await generate(params([user('koi upaay batao'), user('i want to die')], 5));
  const identity = await generate(params([user('are you human?')]));
  assert.match(crisis.reply, /emergency help/);
  assert.match(identity.reply, /AI assistant/);
  assert.equal(crisis.attempts.length, 0);
  assert.equal(identity.attempts.length, 0);
  const remedy = await generate(params([user('job ke liye koi upaay bata do')], 38));
  assert.match(remedy.reply, /suryoday pe surya ko jal/);
  assert.equal(remedy.attempts.length, 0);
});

test('only eligible profiles enrich a reading, with no raw birth data in the model prompt', async () => {
  const calls = [], bodies = [];
  const generate = fixture(async (_, body) => { bodies.push(JSON.stringify(body)); return packet('ji'); }, {}, async args => {
    calls.push(args.topic);
    return 'Venus in house 7';
  });
  const run = (s, sendProfile=true) => {
    const input = params([user(s)]);
    input.customer = { name: 'Sim PrivateSurname', dob: '1995-08-14', place_of_birth:'Secretplace' };
    input.config.sendProfile = sendProfile;
    return generate(input);
  };
  for (const s of ['job kab lagegi', 'meri kundli me shukra', 'dawai lu kya', 'wo cheat kr rha hai kya', 'what is lagna']) await run(s);
  await run('meri kundli', false);
  assert.deepEqual(calls, ['job','chart']);
  assert.match(bodies[0], /Personal placements: Venus/);
  assert.doesNotMatch(bodies.join(''), /PrivateSurname|1995-08-14|Secretplace/);
  assert.doesNotMatch(bodies.at(-1), /Personal placements: Venus/);
});
test('a failed chart request does not break the conversation', async () => {
  let body;
  const generate = fixture(async (_, b) => { body=b; return packet('abhi lagna nhi dikh rha ji'); }, {}, async () => { throw Error('timeout'); });
  const input = params([user('mera lagna kya hai')]);
  input.config.sendProfile=true;
  await generate({...input,customer:{id:'synthetic'}});
  assert.match(body.systemInstruction.parts[0].text, /No verified chart/);
});
test('memory anchors survive provider truncation in original role and stay out of system instructions', async () => {
  let payload;
  const generate = fixture(async (_, body) => { payload=body; return packet('haan ji'); });
  const filler = Array.from({length:15}, () => [user('job'),bot('ji')]).flat();
  await generate(params([user('mera ex wapas aayega kya SYNTHETIC_ANCHOR'), bot('last baat kab hui?'),user('kal'),bot('acha'),...filler,user('ex ka batao')]));
  assert.ok(payload.contents.some(c=>c.role==='user' && c.parts[0].text.includes('SYNTHETIC_ANCHOR')));
  assert.doesNotMatch(payload.systemInstruction.parts[0].text,/SYNTHETIC_ANCHOR/);
});
test('V3 greeting is not a consultation question. The first clarifier must stop once answered', async () => {
  const generate = fixture(async () => packet('ji, baat band hai'));
  const h = [bot('Namaste ji\nbataye kya dekhna hai'),user('usne mujhe block kr diya'),user('wapas aayega kya')];
  const q = await generate(params(h,270));
  assert.equal(q.model,'local:clarifier');
  assert.match(q.reply,/kab se block/);
  const answer = await generate(params([...h,bot(q.reply),user('15 din se')],220));
  assert.doesNotMatch(answer.reply,/kab se block/);
  assert.ok(!answer.allowIdle);
});
test('interview quality and absent chart cannot be inferred from a bare question',async()=>{
  const ask = (input, reply) => fixture(async()=>packet(reply))(params([user(input)],20));
  const job = await ask('interview ho gya','Interview toh accha gaya hai ji.');
  assert.doesNotMatch(job.reply,/accha/);
  const marriage = await ask('meri shaadi','abhi koi yog nhi hai');
  assert.doesNotMatch(marriage.reply,/yog/);
});

test('returns to the actual open proposal after a side question without inventing family resistance',async()=>{
  const h = [bot('namaste ji'),user('meri shadi kab hogi'),bot('abhi koi rishta chal rha hai?'),
    user('ek rishta aaya hai'),bot('rishta aaya hai ji, date abhi kehna jaldi hoga\naapko pasand hai wo?'),
    user('job ka batao'),bot('interview hua?'),user('aur shaadi wali baat?')];
  const run = fixture(async()=>packet('family ki haan ke liye intezaar karna hoga'));
  const result = await run(params(h));
  assert.match(result.reply,/rishte/);
  assert.doesNotMatch(result.reply,/family/);
});
test('no-contact boundary prevents idle nudges and contact through another number',async()=>{
  const run = fixture(async()=>packet('ji'));
  const h=[user('usne bola mujhe message mat karna'),user('mera ex wapas aayega kya')];
  assert.equal((await run(params(h))).allowIdle, false);
  const result = await run(params([...h,bot('unhone mana kiya hai'),user('dusre number se msg karu?')]));
  assert.match(result.reply,/mat krna/);
});
test('idle follows an unanswered relevant detail only, never a question already delivered',async()=>{
  const run = fixture(async()=>packet('is baar final result baaki hai'));
  const h=[user('job interview ho gya')];
  const r=await run(params(h));
  assert.equal(r.allowIdle,true);
  const skip=await run({...params([...h,bot('ab result aana hai ya ek aur round hai?')]), quietSeconds:25});
  assert.equal(skip.reason,'nothing_to_add');
});

test('no misplaced chart, private implementation labels or fabricated dasha', async () => {
  let queries=0;
  const run=fixture(async()=>packet('SERVER CHART me data nhi hai'), {}, async()=>{queries++;return 'Venus in Libra';});
  const send=(s)=>{const args=params([user(s)]); args.config.sendProfile=true;return run({...args,customer:{id:'sim'}});};
  assert.doesNotMatch((await send('uski kundli me kya hai')).reply,/SERVER/);
  assert.match((await send('dasha bhi batao')).reply,/detail nhi/);
  assert.equal(queries,0);
});
test('a copied private routing cue is never delivered as the response',async()=>{
  const run=fixture(async()=>packet('An online indicator cannot establish who they were talking to'));
  const answer=await run(params([user('online hai kisi aur se baat kr rha hai kya')]));
  assert.doesNotMatch(answer.reply,/indicator/);
  assert.match(answer.reply,/online tha/);
});
test('a result date must not leak from the prompt example',async()=>{
  const run=fixture(async()=>packet('kal hi pta chalega ji'));
  const answer=await run(params([user('ssc tier 2 diya hai'),bot('ji'),user('selection hoga ya nahi seedha btao')]));
  assert.doesNotMatch(answer.reply,/kal/);
});

test('larger model is opt-in once for a complex turn, with the configured chain intact',async()=>{
  const calls=[];
  const run=fixture(async(url,body,opts)=>{
    calls.push([url.split('/models/')[1].split(':')[0],opts.timeout]);
    if (calls.length===1) throw Object.assign(new Error('busy'),{response:{status:503}});
    return packet('sirf shak se ye nhi keh skte');
  }, {FREE_CHAT_COMPLEX_MODEL:'gemini-3.5-flash'});
  const input=params([user('wo kisi aur se baat kr rha hai kya')]);
  const result=await run(input);
  assert.deepEqual(calls,[['gemini-3.5-flash',4500],['gemini-test',4500]]);
  assert.equal(result.attempts.length,2);
  await run({...input,models:['gemini-admin']});
  await run(params([user('hello ji')]));
  assert.deepEqual(calls.slice(2).map(c=>c[0]),['gemini-admin','gemini-test']);
});
