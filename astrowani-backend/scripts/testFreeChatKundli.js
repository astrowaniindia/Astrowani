// node --test scripts/testFreeChatKundli.js — synthetic records, no network.
const { test, afterEach, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { getKundliContext } = require('../src/freeChatKundli');

const env = process.env;
const customer = { id: 'a', name: 'Example', dob: '1995-08-14', time_of_birth: '6:30:00', place_of_birth: 'Jaipur, Rajasthan, India' };
const city = {
  name: 'Jaipur', admin1: 'Rajasthan', country: 'India', timezone: 'Asia/Kolkata', feature_code: 'PPLA',
  latitude: 26.92, longitude: 75.79,
};
const chart = {
  status: 200,
  response: {
    0: { full_name: 'Ascendant', zodiac: 'Gemini', house: 1 },
    1: { full_name: 'Venus', zodiac: 'Pisces', house: '10' },
    2: { full_name: 'Moon', zodiac: 'Aquarius', house: 9 },
    3: { full_name: 'injected', zodiac: 'Gemini', house: 5 },
    4: { full_name: 'Mars', zodiac: 'injected', house: 15 },
    lucky_gem: 'injected',
  },
};
const run = (id, topic = 'chart', overrides, secondsLeft = 250) =>
  getKundliContext({ customer: { ...customer, id, ...overrides }, topic, secondsLeft });
function intercept(t, results = [city], response = chart) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => url.pathname.endsWith('search') ? { results } : response };
  });
  return calls;
}
beforeEach(() => {
  process.env = { ...env, JYOTISHAM_API_KEY: 'test', JYOTISHAM_API_BASE_URL: 'https://test.invalid', FREE_CHAT_KUNDLI: 'true' };
});
afterEach(() => { process.env = env; });

test('one geocode + one D1 lookup for concurrent topics, scoped to saved birth profile', async t => {
  const calls = intercept(t, [{ ...city, admin1: 'Other' }, city]);
  const [love, all] = await Promise.all([run('a', 'love'), run('a')]);
  assert.equal(calls.length, 2);
  const [geo, d1] = calls;
  assert.equal(geo.url.searchParams.get('name'), 'Jaipur');
  assert.equal(geo.options.headers, undefined);
  assert.equal(geo.options.signal, d1.options.signal);
  assert.ok(geo.options.signal instanceof AbortSignal);
  assert.equal(d1.options.headers.key, 'test');
  assert.equal(d1.url.pathname, '/api/horoscope/planet-details');
  assert.deepEqual(Object.fromEntries(d1.url.searchParams), {
    date: '14/08/1995', time: '06:30', latitude: '26.92', longitude: '75.79', tz: '5.5', lang: 'en',
  });
  assert.match(love, /Venus.+Pisces.+10/);
  assert.doesNotMatch(love, /Moon|Ascendant/);
  assert.match(all, /Ascendant.+Moon/);
  assert.doesNotMatch(all, /Example|injected|Jaipur|1995|Mars/);
  assert.equal(await run('a', 'chart', {}, 2), all);
  assert.equal(calls.length, 2);
  await run('a', 'chart', { time_of_birth: '11:30' });
  assert.equal(calls.length, 4);
});

test('ineligible, incomplete, disabled and too-late requests never leave the process', async t => {
  const calls = intercept(t);
  for (const missing of [{ dob: '1995-02-29' }, { place_of_birth: 'unknown123' }, { time_of_birth: '' }, { time_of_birth: '24:01' }]) {
    assert.equal(await run('b', 'job', missing), '');
  }
  assert.equal(await run('b', 'betrayal'), '');
  assert.equal(await run('b', 'job', {}, 9), '');
  process.env.FREE_CHAT_KUNDLI = 'false';
  assert.equal(await run('b'), '');
  delete process.env.FREE_CHAT_KUNDLI;
  delete process.env.JYOTISHAM_API_KEY;
  assert.equal(await run('b'), '');
  assert.equal(calls.length, 0);
});

test('ambiguous city does not produce a chart', async t => {
  const calls = intercept(t, [city, { ...city, latitude: 20 }]);
  assert.equal(await run('c'), '');
  assert.equal(calls.length, 1);
});

test('reject DST gaps and overlaps, use historical timezone offset when unambiguous', async t => {
  const calls = intercept(t, [{ ...city, name: 'London', timezone: 'Europe/London' }]);
  const london = { place_of_birth: 'London', time_of_birth: '01:30' };
  for (const dob of ['2020-03-29', '2020-10-25']) assert.equal(await run('d', 'job', { ...london, dob }), '');
  assert.equal(calls.length, 2);
  assert.ok(await run('d', 'job', { ...london, dob: '2020-06-21' }));
  assert.equal(calls[3].url.searchParams.get('tz'), '1');
});

test('provider errors and malformed responses never reach a customer or repeat every turn', async t => {
  const calls = intercept(t, [city], { ...chart, status: 429 });
  assert.equal(await run('e'), '');
  assert.equal(await run('e'), '');
  assert.equal(calls.length, 2);
  globalThis.fetch.mock.mockImplementation(async () => { throw new Error('connection timed out'); });
  assert.equal(await run('f'), '');
});

test('quota exhaustion temporarily suppresses new requests but keeps cached facts', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const calls = intercept(t);
  const cached = await run('g');
  assert.ok(cached);
  globalThis.fetch.mock.mockImplementationOnce(async () => ({ status: 429, ok: false }));
  assert.equal(await run('h'), '');
  assert.equal(await run('i'), '');
  assert.equal(await run('g'), cached);
  assert.equal(calls.length, 2);
  now += 61000;
  assert.ok(await run('i'));
  assert.equal(calls.length, 4);
});
