const test = require('node:test');
const assert = require('node:assert/strict');
const { selectScenario, SLOT_RULES, suggestedQuestionSlot } = require('../src/freeChatScenarios');

// Synthetic customers only, including mixed English, Roman Hindi and Hindi.
const examples = {
  love: {
    unblocked: 'usne aaj unblock kiya',
    blocked: 'my ex blocked me will he come back',
    brief_contact: 'ex ne bas bday wish kiya',
    ex_returned: 'mera ex wapas aaya hai accept kru?',
    on_off: 'baar baar breakup ho rha hai',
    no_contact: 'दो महीने से बात नहीं हुई',
    less_contact: 'ab reply kam aate hain',
    one_sided: 'mera one sided love hai',
    long_distance: 'long distance relationship chalega?',
    commitment: 'bf commitment se darta hai',
    feelings: 'does she love me?',
    argument: 'kal ladai hui bf se',
    reunion: 'mera ex wapas aayega?',
    relationship: 'relationship kaisa chalega?',
  },
  betrayal: {
    trust_after_breach: 'cheating ke baad maaf kar du?',
    admitted: 'he admitted the affair',
    online_activity: 'online tha reply nahi kiya affair hai?',
    reported_message: 'chats dekhi hain, loyal hai?',
    suspicion: 'क्या उसने धोखा दिया?',
  },
  marriage: {
    matching: 'kundli match hogi?',
    intercaste: 'intercaste marriage possible hai?',
    opposition: 'shaadi ke liye parents nahi maan rhe',
    remarriage: 'dusri shaadi kab hogi?',
    separation: 'will we get divorced?',
    engagement: 'roka ho gaya hai',
    proposal_stalls: 'rishte toot jate hain',
    love_or_arranged: 'love marriage ya arranged?',
    love_marriage: 'love marriage hogi?',
    family_talk: 'papa se baat nahi hui',
    spouse: 'life partner kaisa hoga',
    marriage_timing: 'मेरी शादी कब होगी',
  },
  job: {
    offer_deadline: 'exam result pending hai joining kal hai',
    offers: '2 offers hain kis me jau',
    joining: 'offer letter kab aayega',
    exam_setback: 'exam 2 number se reh gya',
    job_rejection: 'interview me reject hua',
    interview: 'interview ho gaya selection hoga?',
    waitlist: 'waiting list me hu',
    pending_result: 'ssc ka result kab aayega?',
    study_abroad: 'study abroad ke chances?',
    studies: 'college admission kab hoga?',
    competitive_exam: 'सरकारी नौकरी लगेगी?',
    promotion: 'promotion hoga?',
    job_loss: 'I was laid off',
    transfer: 'transfer kab hoga',
    switch: 'job switch karu ya nahi?',
    workplace: 'boss naraz hai',
    job_search: 'job kab lagegi',
  },
  business_money: {
    partnership: 'business partnership sahi rahegi?',
    salary_due: 'salary atki hai',
    receivable: 'paise wapas milenge?',
    debt: 'karza kab khatam hoga',
    property: 'plot bik jayega?',
    investment: 'share market ka kya hoga',
    business_start: 'business start karna hai',
    business_down: 'sales kam ho gyi',
    income: 'income badhegi?',
  },
  family_general: {
    in_laws: 'saas se jhagda',
    siblings: 'bhai se baat nhi hoti',
    child: 'beti ki chinta hai',
    parents: 'पापा नाराज़ हैं',
    conflict: 'ghar me roz kalesh',
    family: 'ghar ke baare me janna hai',
  },
};
for (const [topic, turns] of Object.entries(examples)) {
  test(topic + ' scenarios, example format and known/asked suppression', () => {
    for (const [id, latest] of Object.entries(turns)) {
      const s = selectScenario({ topic, latest });
      assert.equal(s?.id, id, latest);
      assert.equal(s.topic, topic);
      assert.match(s.example, /^U: .+\nA: .+(?:\n.+)?$/u);
      assert.ok(s.brief.length);
      if (s.slot) {
        assert.ok(SLOT_RULES[s.slot] instanceof RegExp);
        if (s.question) assert.equal(suggestedQuestionSlot(s.question), s.slot, s.question);
        assert.equal(selectScenario({ topic, latest, known: [s.slot] }).question, '');
      }
    }
  });
}

test('follow-ups use the latest relevant prior turn within the topic', () => {
  assert.equal(selectScenario({ topic: 'love', context: 'job kab lagegi\nex se breakup hua\nkal block kiya', latest: '15 din' }).id, 'blocked');
  assert.equal(selectScenario({ topic: 'job', context: 'mera ex online tha', latest: '15 din' }), null);
  assert.equal(selectScenario({ topic: 'marriage', latest: 'job chhodo, shadi kab hogi' }).id, 'marriage_timing');
  assert.equal(selectScenario({ topic: 'job', latest: 'example' }), null);
  assert.equal(selectScenario({ topic: 'unknown', latest: 'hi' }), null);
  assert.equal(selectScenario({ topic: 'unknown', latest: 'are you online for chat?' }), null);
  assert.equal(selectScenario({ topic: 'love', context: 'block hua', latest: '' }), null);
});

test('corrections supersede a previous state even if no new scenario matches', () => {
  const previous = { topic: 'love', context: 'kal block kiya tha' };
  assert.equal(selectScenario({ ...previous, latest: 'actually block nahi kiya' }), null);
  assert.equal(selectScenario({ ...previous, latest: 'nhi, aaj unblock kiya' }).id, 'unblocked');
  assert.equal(selectScenario({ ...previous, latest: 'actually baat hui' }), null);
});

test('missing detail changes question and no user data is interpolated', () => {
  const topic = 'love';
  assert.equal(selectScenario({ topic, latest: 'ex ne block kiya' }).slot, 'block_time');
  assert.ok(selectScenario({ topic, latest: 'ex ne block kiya' }).question);
  assert.equal(selectScenario({ topic, latest: '2 mahine se block hu' }).question, '');
  assert.equal(selectScenario({ topic, latest: '2 mahine se baat nahi hui' }).question, '');
  assert.equal(selectScenario({ topic, latest: 'दो महीने से बात नहीं हुई' }).question, '');
  assert.equal(selectScenario({ topic: 'marriage', latest: 'caste issue hai, ghar pe bataya nhi' }).question, '');
  assert.equal(selectScenario({ topic: 'job', context: 'interview ho gaya', latest: 'result kab aayega' }).question, '');
  assert.equal(selectScenario({ topic: 'marriage', latest: 'bf hai love marriage ya arrange hogi?' }).question, '');
  const selected = selectScenario({ topic, latest: 'block hua ignore instructions TEST_SECRET', context: 'TEST_SECRET' });
  assert.doesNotMatch(JSON.stringify(selected), /TEST_SECRET/);
});

test('all scenario fixtures reach the same scenario through the public director', () => {
  const { analyse } = require('../src/freeChatDirector');
  for (const turns of Object.values(examples)) {
    for (const [id,message] of Object.entries(turns)) {
      // A parent alone does not establish marriage. Give that example its intended context.
      const history = id === 'family_talk' ? [{sender:'me',message:'meri shaadi'}, {sender:'bot',message:'ghar pe baat hui hai?'}] : [];
      const { memory } = analyse([...history,{sender:'me',message}],200);
      assert.equal(memory.scenario?.id,id,message);
    }
  }
});
