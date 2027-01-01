// Ephemeral server-only notebook alongside an acknowledged visible transcript.
// A cursor never implies the last generated reply was delivered.
const { randomUUID } = require('node:crypto');
const INPUT_LIMIT = 160;
function createSessions({ limit = 512, ttl = 10 * 60_000, now = Date.now } = {}) {
  const cache = new Map();
  function remove(id) {
    const old = cache.get(id);
    if (old) clearTimeout(old.timer);
    cache.delete(id);
  }
  function read(customer, body) {
    const id = typeof body.cursor === 'string' ? body.cursor : '';
    const entry = cache.get(id);
    if (id && (!entry || entry.owner !== customer.id || entry.expires <= now() ||
        body.offset !== entry.offset || !Array.isArray(body.delta))) return null;
    const extra = id ? body.delta : Array.isArray(body.history) ? body.history : [];
    const history = [...(entry?.history || []), ...extra.slice(-INPUT_LIMIT)].slice(-INPUT_LIMIT);
    return { history, id, notebook: { ...entry?.notebook }, owner: customer.id, offset: (entry?.offset || 0) + extra.length, affinity: entry?.affinity };
  }
  function save(snapshot, affinity) {
    const { id, history, owner, offset } = snapshot;
    if (id) remove(id);
    if (cache.size >= limit) remove(cache.keys().next().value);
    const cursor = randomUUID();
    const timer = setTimeout(() => remove(cursor), ttl);
    timer.unref?.();
    cache.set(cursor, { notebook: { ...snapshot.notebook }, owner, offset, expires: now()+ttl, timer, affinity: affinity || snapshot.affinity,
      history: history.map(m => ({ sender: m?.sender === 'me' ? 'me' : 'bot',
        message: typeof m?.message === 'string' ? m.message.slice(0,600) : '', holding: !!m?.holding })) });
    return { cursor, offset };
  }
  return {read, save};
}
module.exports = {createSessions};
