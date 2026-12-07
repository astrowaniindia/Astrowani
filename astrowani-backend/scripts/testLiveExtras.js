// Offline checks for the live room state and live-extras settings parsing.
// No network, no database.   node scripts/testLiveExtras.js
if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = require('ws');
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-key';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(40);

let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };

const rs = require('../src/liveRoomState');
const { parseQuestionConfig, parseAlertConfig, liveTitle } = require('../src/liveExtras');
const { prepareLiveComment } = require('../src/liveModeration');

(async () => {
  const S = '11111111-1111-4111-8111-111111111111';
  const C = '22222222-2222-4222-8222-222222222222';
  const T0 = 1.8e12;

  // Slow mode is off by default: any number of comments pass.
  check('slow mode off by default', rs.slowModeWait(S, C, 1000) === 0 && rs.slowModeWait(S, C, 1001) === 0);
  check('only allowed slow mode values', rs.setSlowMode(S, 7) === 0 && rs.setSlowMode(S, 15) === 15);
  check('slow mode: first comment passes', rs.slowModeWait(S, C, T0) === 0);
  check('slow mode: second within 15s waits', rs.slowModeWait(S, C, T0 + 2000) === 13);
  check('slow mode: a refused try does not restart the wait', rs.slowModeWait(S, C, T0 + 14000) === 1);
  check('slow mode: after 15s passes', rs.slowModeWait(S, C, T0 + 15000) === 0);
  check('slow mode: another viewer is independent', rs.slowModeWait(S, 'other', T0 + 15001) === 0);
  rs.setSlowMode(S, 0);
  check('slow mode back off', rs.slowModeWait(S, C, T0 + 15002) === 0);

  check('mute: not muted by default', rs.isMuted(S, C) === false);
  rs.setMuted(S, C, true);
  check('mute applies to that live', rs.isMuted(S, C) === true);
  check('mute does not reach another live', rs.isMuted('33333333-3333-4333-8333-333333333333', C) === false);
  rs.setMuted(S, C, false);
  check('unmute', rs.isMuted(S, C) === false);

  rs.setPinned(S, 'announcement', { text: 'hello' });
  check('announcement pin is in the snapshot', rs.snapshot(S).pinnedAnnouncement.text === 'hello');
  check('pinning the announcement does not touch the comment slot', rs.snapshot(S).pinnedComment === null);
  rs.setPinned(S, 'comment', { text: 'a question', name: 'Someone' });
  check('comment pin is in the snapshot', rs.snapshot(S).pinnedComment.text === 'a question');
  check('pinning the comment does not clear the announcement', rs.snapshot(S).pinnedAnnouncement.text === 'hello');
  rs.setPinned(S, 'announcement', null);
  check('unpinning the announcement leaves the comment pinned', rs.snapshot(S).pinnedAnnouncement === null && rs.snapshot(S).pinnedComment.text === 'a question');
  rs.clear(S);
  check('ending the live clears both pins and mutes', rs.snapshot(S).pinnedAnnouncement === null && rs.snapshot(S).pinnedComment === null && rs.isMuted(S, C) === false);

  // Reactions: generous limit, batched.
  let allowed = 0;
  for (let i = 0; i < 15; i++) if (rs.allowReaction('sock', 5000)) allowed++;
  check('10 reactions a second per viewer', allowed === 10);
  check('next second resets', rs.allowReaction('sock', 6001) === true);
  check('unknown emoji refused', rs.queueReaction(S, 'X', () => {}) === false);
  const batches = [];
  for (let i = 0; i < 5; i++) rs.queueReaction(S, '❤️', (c) => batches.push(c));
  rs.queueReaction(S, '🙏', (c) => batches.push(c));
  await new Promise((r) => setTimeout(r, 500));
  check('reactions arrive as one counted batch', batches.length === 1 && batches[0]['❤️'] === 5 && batches[0]['🙏'] === 1);

  // Settings.
  check('question default Rs 21 on', JSON.stringify(parseQuestionConfig(null)) === JSON.stringify({ enabled: true, price: 21 }));
  check('question price from a plain number string', parseQuestionConfig('51').price === 51);
  check('question 0 switches it off', parseQuestionConfig('0').enabled === false);
  check('question object off', parseQuestionConfig({ enabled: false }).enabled === false);
  check('question price capped', parseQuestionConfig('99999').price === 5000);
  const a = parseAlertConfig(null);
  check('alerts default on, 3h, 4/day', a.followers && a.allCustomers && a.allCooldownHours === 3 && a.allPerDay === 4);
  check('alerts: only literal false turns off', parseAlertConfig({ allCustomers: 'no' }).allCustomers === true
    && parseAlertConfig({ allCustomers: false }).allCustomers === false);
  check('empty title keeps the old default', liveTitle('   ') === 'Live now');
  check('title is trimmed and capped', liveTitle('x'.repeat(200)).length === 80);
  check('title masks a phone number', !/9876543210/.test(liveTitle('call me 9876543210')));

  // Comment refusal surfaces a reason. An unauthenticated comment is still just dropped.
  let refused = null;
  const out = await prepareLiveComment({ token: null, socketKey: 'k', data: { sessionId: S, message: 'hi' }, onRefused: (r) => { refused = r; } });
  check('no token: dropped, no refusal callback', out === null && refused === null);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
