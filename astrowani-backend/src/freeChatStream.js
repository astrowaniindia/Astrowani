// Buffer until STOP so the UI never sees a thought, partial safety response,
// or truncated bubble. Observe first *visible* token separately from completion.
async function readGeminiStream(stream, start) {
  const decoder = new TextDecoder();
  let lineBuffer='', text='', finishReason, firstMs, usageMetadata, promptFeedback;
  function parse(line) {
    if (!line.startsWith('data:')) return;
    const payload=line.slice(5).trim();
    if (!payload || payload==='[DONE]') return;
    const event=JSON.parse(payload);
    if (event.error) throw new Error('Stream rejected');
    usageMetadata=event.usageMetadata || usageMetadata;
    promptFeedback=event.promptFeedback || promptFeedback;
    const candidate=event.candidates?.[0];
    finishReason=candidate?.finishReason || finishReason;
    for(const part of candidate?.content?.parts || []) {
      if (part.thought || typeof part.text!=='string') continue;
      if (firstMs == null && part.text.trim()) firstMs=Date.now()-start;
      text+=part.text;
    }
  }
  for await (const chunk of stream) {
    lineBuffer+=decoder.decode(chunk,{stream:true});
    const lines=lineBuffer.split('\n');
    lineBuffer=lines.pop();
    for(const line of lines) parse(line);
  }
  parse(lineBuffer + decoder.decode());
  if (finishReason!=='STOP') text='';
  return {usageMetadata,promptFeedback,firstMs,candidates:[{finishReason,content:{parts:[{text}]}}]};
}
module.exports = {readGeminiStream};
