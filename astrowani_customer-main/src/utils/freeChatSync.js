// The chat UI is append-only. Cache only the prefix acknowledged by this
// particular server, never assume a generated bubble was actually shown.
export async function sendConversation(ref, history, post, signal) {
  const prior = ref.current;
  const reuse = prior && prior.offset <= history.length &&
    prior.prefix.every((m, i) => history[i].sender === m.sender && history[i].message === m.message);
  const full = {sessionV3:true,history};
  let data = await post(reuse ? {sessionV3:true,cursor:prior.cursor,offset:prior.offset,delta:history.slice(prior.offset)} : full);
  if (reuse && data?.resync && !signal?.aborted) data = await post(full);
  if (ref.current === prior && !signal?.aborted && typeof data?.cursor === 'string' && data.offset === history.length) {
    ref.current = {cursor:data.cursor,offset:data.offset,prefix:history};
  }
  return data;
}

// Concurrent persistence requests may overlap. Acknowledging a newer batch
// must never move the cursor backwards when an older response arrives late.
export async function persistNewMessages(ref, messages, post) {
  const start = ref.current;
  const pending = messages.slice(start);
  if (!pending.length) return;
  const data = await post(pending);
  if (data?.success && data.saved === pending.length) ref.current = Math.max(ref.current,messages.length);
}
