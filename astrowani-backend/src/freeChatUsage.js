// Standard global list prices per million tokens. Not the customer's bill.
const prices = {
  'gemini-3.5-flash-lite':[0.30,0.03,2.50],
  'gemini-3.5-flash':[1.50,0.15,9],
  'gemini-3.1-flash-lite':[0.25,0.025,1.50],
};
function usageFor(model, meta) {
  if (!Number.isFinite(meta?.promptTokenCount)) return null;
  const input = meta.promptTokenCount;
  const cached = meta.cachedContentTokenCount ?? 0;
  const thinking = meta.thoughtsTokenCount || 0;
  const output = (meta.candidatesTokenCount || 0) + thinking;
  const rates = prices[model];
  const cost = rates ? ((input-cached)*rates[0]+cached*rates[1]+output*rates[2])/1e6 : null;
  return {input,cached,output,thinking,cost};
}
module.exports = {usageFor};
