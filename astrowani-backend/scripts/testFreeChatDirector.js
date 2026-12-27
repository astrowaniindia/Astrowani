const test = require('node:test');
const assert = require('node:assert/strict');
const { analyse, buildSystemPrompt, detectTopic, detectMentalState } = require('../src/freeChatDirector');
const me = (message) => ({ sender: 'me', message });
const bot = (message) => ({ sender: 'bot', message });
const build = (history, opts = {}) => buildSystemPrompt({ history, secondsLeft: 200, ...opts });
test('topic follows current question, not a stale keyword or substring', () => {
  assert.equal(detectTopic([me('job ka result'), bot('acha'), me('job chhodo, shaadi kab hogi')]), 'marriage');
  assert.equal(detectTopic([me('marriage examples chahiye')]), 'marriage');
  assert.equal(detectTopic([me('मेरी नौकरी कब लगेगी')]), 'job');
  assert.equal(detectTopic([me('wo mera partner hai, kya kisi aur se bat kr rha hai')]), 'betrayal');
});
test('counts adjacent assistant bubbles as one turn', () => {
  const f = analyse([bot('Namaste ji'), bot('batayein'), me('job kab lagegi')], 280);
  assert.equal(f.botTurns, 1);
  assert.equal(f.stage, 'checking');
});
test('checking occurs at first substantive turn only', () => {
  assert.equal(analyse([me('hi')], 300).stage, 'opening');
  assert.equal(analyse([me('job kab lagegi')], 290).stage, 'first');
  const f = analyse([bot('namaste'), me('job kab lagegi'), bot('interview hua kya?'), me('haan hua')], 270);
  assert.equal(f.stage, 'understand');
  assert.equal(f.lastBotHadQ, true);
});
test('short successive customer messages are one cue; repeats are distinct turns', () => {
  const f = analyse([me('ex wapas'), me('kab aayega'), bot('abhi keh nhi sakte'), me('ex wapas kab aayega')], 150);
  assert.equal(f.mentalState, 'reassurance_loop');
  assert.equal(f.timesAsked, 2);
  assert.equal(detectMentalState({ pending: ['100% batao'] }), 'reassurance_loop');
});
test('closing answers directly; requested optional remedy is complete and not restarted', () => {
  const late = build([bot('acha'), me('job kab milegi')], { secondsLeft: 35 });
  assert.doesNotMatch(late.system, /Give this complete optional devotional practice/);
  const asked = build([me('job ke liye upaay')], { secondsLeft: 20 });
  assert.match(asked.system, /suryoday pe surya ko jal/);
  const follow = build([me('job ke liye upaay'), bot('agar aap chaho toh ek optional upaay'), bot('suryoday pe surya ko jal chadha sakte ho'), me('upaay repeat karo')]);
  assert.doesNotMatch(follow.system, /Give this complete optional devotional practice/);
  assert.match(follow.system, /already shared/);
  assert.equal(analyse([me('mantra mat batana')], 60).asksRemedy, false);
});
test('quiet follow-up is not a cold read and personal data can be omitted', () => {
  const { system } = build([me('ex blocked'), bot('abhi contact nahi hai?')], { quietSeconds: 25, sendProfile: false, customer: { name: 'DO_NOT_SEND', dob: '2000-01-01' } });
  assert.match(system, /neutral check-in/);
  assert.doesNotMatch(system, /DO_NOT_SEND|2000-01-01|last baat kab hui thi/);
  assert.match(system, /not a human astrologer/);
  assert.ok(system.length < 4200);
});
test('case router chooses answer goals before the timer or persona', () => {
  const examples = [
    ['are you human', 'identity'],
    ['kundli me meri dasha kya hai', 'chart'],
    ['medicine leni chahiye?', 'consequential'],
    ['mera ex kisi aur se baat kr rha hai kya', 'verify'],
    ['shaadi kab hogi', 'timing'],
    ['should I switch my job', 'decision'],
    ['exam clear hoga', 'outcome'],
    ['job ke liye upaay batao', 'remedy'],
    ['kya bolu?', 'clarify'],
    ['i want to die, koi upaay', 'safety'],
  ];
  for (const [input, expected] of examples) {
    const { facts, system } = build([me(input)], { secondsLeft: 12 });
    assert.equal(facts.caseState.intent, expected, input);
    assert.match(system, /Response goal:/);
    if (expected === 'safety') {
      assert.doesNotMatch(system, /Idea[l] style|Example for tone|surya ko jal/);
      assert.match(system, /immediate safety concern first/);
    }
  }
});
test('evidence uses current reported facts, not guesses or a superseded topic', () => {
  const direct = build([me('interview ho gaya, selection kab hoga')]);
  assert.deepEqual(direct.facts.caseState.evidence, ['interview_done']);
  const suspect = build([me('shayad blocked me')]);
  assert.deepEqual(suspect.facts.caseState.evidence, []);
  const correction = build([me('blocked me'), bot('acha'), me('actually, reply aaya')]);
  assert.equal(correction.facts.caseState.flags.correction, true);
  assert.deepEqual(correction.facts.caseState.evidence, ['contact']);
  assert.equal(build([me('job milegi'), bot('result baaki hai'), me('kab?')]).facts.caseState.secondaryIntent, 'timing');
});
test('one clarifier when needed; no engagement question after a claim check', () => {
  assert.equal(build([me('kya bolu?')]).facts.caseState.questionBudget, 'one_clarifier');
  assert.equal(build([me('kisi aur se baat kr rha hai kya?')]).facts.caseState.questionBudget, 'none');
  assert.equal(build([me('exam result kab'), bot('aapka exam ho gaya?'), me('result kab')]).facts.caseState.questionBudget, 'none');
});


test('replay regressions: filler is not a topic, and family context refines the existing question', () => {
  assert.equal(detectTopic([me('haan par abhi nhi')]), 'unknown');
  assert.equal(detectTopic([me('meri shaadi'), bot('ghar pe baat hui?'), me('parents nhi maan rhe')]), 'marriage');
  assert.doesNotMatch(build([me('kal ka kya')]).system, /ghar me roz jhagda/);
});
test('split customer bubbles preserve reported facts independently of questions', () => {
  const p = build([me('2 mahine se block hu'), me('kya wapas aayega')]).facts.caseState;
  assert.deepEqual(p.evidence, ['no_contact']);
  assert.equal(p.intent, 'outcome');
  assert.equal(build([me('what is sade sati')]).facts.caseState.intent, 'concept');
  assert.equal(build([me("i don't want to die, bas job ki tension hai")]).facts.caseState.flags.safety, false);
  assert.equal(build([me("i don't want to die but i might hurt myself")]).facts.caseState.flags.safety, true);
});

test('timer alone never introduces a practice', () => {
  const h=[bot('Namaste ji'),me('job ka interview ho gaya'),bot('ab result baaki hai'),me('pakka selection hoga kya')];
  for (const secondsLeft of [80,40,10]) {
    const late = build(h,{secondsLeft});
    assert.doesNotMatch(late.system,/suryoday pe surya ko jal/);
    assert.equal(late.facts.caseState.questionBudget, 'none');
  }
});

test('V3 asks a useful missing question on the first turn and recognises punctuation-free answers', () => {
  const opened = [bot('Namaste ji'), me('usne block kr diya kya wo wapas aayega')];
  const first = build(opened).facts;
  assert.equal(first.memory.scenario.id, 'blocked');
  assert.equal(first.caseState.questionBudget, 'one_if_needed');
  const h = [...opened,bot('kab se block hai'),me('15 din se')];
  const {facts,system} = build(h);
  assert.equal(facts.memory.answeredSlot,'block_time');
  assert.ok(facts.memory.known.includes('block_time'));
  assert.equal(facts.memory.resume,true);
  assert.equal(facts.caseState.questionBudget,'none');
  assert.match(system,/answer their earlier question/);
  assert.equal(build([me('job kab lagegi')]).facts.mentalState,'curious_open');
});
test('V3 keeps answered slots and corrections within their thread', () => {
  const h = [me('mera ex 2 mahine se block kr ke baitha hai'),bot('acha ji'),me('actually maine usko block kiya tha')];
  const {facts,system} = build(h);
  assert.ok(facts.memory.known.includes('block_time'));
  assert.match(system,/latest correction/);
  assert.equal(facts.caseState.questionBudget,'none');
  const job = [...h,bot('ji'),me('ab ssc cgl ka batao')];
  assert.ok(!build(job).facts.memory.known.includes('block_time'));
  const back = build([...job,bot('kaunsa tier'),me('mera ex wapas aayega kya')]);
  assert.ok(back.facts.memory.returning);
  assert.ok(back.facts.memory.known.includes('block_time'));
});
test('a short response to a question is not a new prompt or a new issue', () => {
  const f = build([me('govt job kab lagegi'),bot('paper de diya ya taiyari chal rhi hai?'),me('haan')]).facts;
  assert.equal(f.memory.resume,true);
  assert.equal(f.caseState.intent,'respond');
  assert.equal(f.caseState.questionBudget,'none');
});
test('speculation is not evidence and the assistant cannot supply customer facts', () => {
  const f=build([me('mera ex'),bot('2 mahine se block hai?'),me('shayad usne kal block kiya')]).facts;
  assert.deepEqual(f.caseState.evidence,[]);
  assert.equal(f.memory.known.includes('block_time'),false);
});
