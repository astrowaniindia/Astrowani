const test = require('node:test');
const assert = require('node:assert/strict');
const modulePromise = require('./loadFreeChatUtility')('freeChatFallback.js');
const user = (message) => ({ sender: 'me', message });
const bot = (message) => ({ sender: 'bot', message });
test('role-play: fragmented question, suspected betrayal, late devotional request', async () => {
  const { getOpeningMessage, getOfflineFreeChatReply: reply } = await modulePromise;
  const h = [bot(getOpeningMessage()), user('partner'), user('kisi aur se baat kr rha hai kya')];
  const r = reply(h);
  assert.match(r, /doubt hai/);
  h.push(bot(r), user('koi upaay?'));
  assert.match(reply(h), /prarthna\n/);
  h.push(bot(reply(h)), user('upaay fir batao'));
  assert.match(reply(h), /optional/);
});
test('role-play: job timeline, short follow-up, sudden topic change', async () => {
  const { getOfflineFreeChatReply: reply } = await modulePromise;
  const h = [user('job milne ka chance'), user('kab')];
  const r = reply(h);
  assert.match(r, /job kab/);
  assert.doesNotMatch(r, /result baaki/);
  h.push(bot(r), user('kab?'));
  assert.notEqual(reply(h), r);
  h.push(bot(reply(h)), user('chhodo, shaadi kab hogi'));
  assert.match(reply(h), /shaadi ka time/);
});
test('role-play: blocked, timing in a fragment, topic change and devotional request', async () => {
  const { getOfflineFreeChatReply: reply } = await modulePromise;
  const h = [user('usne'), { ...bot('ek min ji'), holding: true }, user('block kr diya')];
  assert.match(reply(h), /kab se baat band/);
  h.push(bot(reply(h)), user('15 din se'));
  assert.match(reply(h), /jhagda/);
  h.push(bot(reply(h)), user('ssc cgl'));
  assert.match(reply(h), /stage/);
  h.push(bot(reply(h)), user('upay bhi batao'));
  assert.match(reply(h), /surya ko jal/);
});
test('role-play: direct identity, crisis mixed with remedy, no clinical certainty', async () => {
  const { getOfflineFreeChatReply: reply } = await modulePromise;
  assert.match(reply([user('aap real pandit ho?')]), /AI assistant/);
  assert.match(reply([user('koi upaay batao, i want to die')]), /emergency help/);
  assert.match(reply([user('dawa leni chahiye kya')]), /qualified professional/);
  assert.doesNotMatch(reply([user('koi upaay mat batana')]), /prarthna/);
});
test('role-play: avoid re-asking supplied details or assuming infidelity', async () => {
  const { getOfflineFreeChatReply: reply } = await modulePromise;
  assert.doesNotMatch(reply([user('interview ho gaya')]), /abhi hona/);
  assert.doesNotMatch(reply([user('15 din se block hu')]), /kab se/);
  assert.doesNotMatch(reply([user('does he love me')]), /doubt|kisi aur/);
  const h = [user('mera partner')];
  h.push(bot(reply(h)), user('nhi'));
  assert.match(reply(h), /kab se baat band/);
});

test('provider outage preserves no-contact, relationship and payment context', async () => {
  const {getOfflineFreeChatReply: reply}=await modulePromise;
  assert.match(reply([user('usne bola message mat karna'),bot('ji'),user('dusre number se msg karu')]),/contact mat/);
  assert.match(reply([user('mera ex block kr diya'),bot('jhagda hua?'),user('jhagda hua tha')]),/breakup/);
  assert.match(reply([user('client ne payment rok di'),bot('date mili?'),user('date di thi kal ki')]),/payment/);
  assert.match(reply([user('govt job kab lagegi'),bot('paper diya?'),user('tier 2 diya hai')]),/result/);
});
