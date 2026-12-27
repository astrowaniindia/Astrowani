#!/usr/bin/env node
// Live, synthetic only. No database or app analytics. Stream both providers
// to measure the first visible text separately from end-of-response time.
const cases = require('./freeChatBenchmarkCases.json');
const fixture = require('./freeChatHarness');
const {DEFAULT_PERSONA_STYLE} = require('../src/freeChatDirector');
const {createSessions} = require('../src/freeChatSessions');
const mobile = require('../../astrowani_customer-main/scripts/loadFreeChatUtility')('freeChatFallback.js');
const models = {lite:'gemini-3.5-flash-lite',flash:'gemini-3.5-flash',intellect:'prime-intellect/intellect-4:free'};
const variant = process.argv[3];
const model=models[variant], router=variant==='intellect';
const startup=process.argv.includes('--startup');
const key=router ? process.env.OPENROUTER_API_KEY : startup ? process.env.GEMINI_API_KEY_STARTUP : process.env.GEMINI_API_KEY_CONSULT;
// Space customer turns apart without charging artificial delays to model latency.
const pace=process.argv.includes('--paced') ? 8500 : 0;
let nextRequest=0;
if (process.argv[2]!=='--live' || !Object.hasOwn(models,variant) || !key) {
  console.error('Use --live lite|flash|intellect and supply the matching project key.'); process.exit(2);
}
const sessions=createSessions();
const customer={id:'simulated'};
const chart='Customer natal D1 placements from Jyotisham: [{"planet":"Venus","sign":"Libra","house":7},{"planet":"Moon","sign":"Cancer","house":4}]. Use one traditional interpretation. No timing, dasha or transits supplied.';
function routerBody(body){
  return {model,stream:true,stream_options:{include_usage:true},temperature:body.generationConfig.temperature,
    reasoning:{effort:'low',exclude:true},max_tokens:1024,
    messages:[{role:'system',content:body.systemInstruction.parts[0].text}, ...body.contents.map(m=>({
      role:m.role==='model'?'assistant':'user',content:m.parts.map(p=>p.text).join('')}))]};
}
async function stream(url,body,opts,record) {
  const start=Date.now();
  nextRequest=start+pace;
  const res=await fetch(router?'https://openrouter.ai/api/v1/chat/completions':url.replace(':generateContent',':streamGenerateContent?alt=sse'),{
    method:'POST',headers:router?{Authorization:'Bearer '+key,'Content-Type':'application/json'}:opts.headers,
    signal:AbortSignal.timeout(opts.timeout),redirect:'error',body:JSON.stringify(router?routerBody(body):body)});
  record.status=res.status;
  if(!res.ok) {
    const data=await res.json().catch(()=>({}));
    const wait=Number(res.headers.get('retry-after'));
    if(wait>0 && wait<=90) nextRequest=Math.max(nextRequest,Date.now()+wait*1000);
    record.errorType=data.error?.status || (data.error?.message?.includes('upstream')?'upstream':'rejected');
    throw Object.assign(Error('provider rejection'), {response:{status:res.status,data}});
  }
  if (!router) return {data:res.body};
  let buffer='',answer='',usage,finish,complete=false;
  const decoder=new TextDecoder();
  for await (const chunk of res.body) {
    buffer+=decoder.decode(chunk,{stream:true});
    const lines=buffer.split('\n');
    buffer=lines.pop();
    for(const line of lines) {
      if(!line.startsWith('data:')) continue;
      const payload=line.slice(5).trim();
      if(!payload || payload==='[DONE]') continue;
      const msg=JSON.parse(payload);
      if(msg.error) throw Error('stream error');
      const choice=msg.choices?.[0];
      const visible=choice?.delta?.content;
      if(visible) {
        if(!answer.trim() && visible.trim()) record.firstMs=Date.now()-start;
        answer+=visible;
      }
      usage=msg.usage||usage;
      finish=choice?.finish_reason||finish;
      if(finish) complete=true;
    }
  }
  record.finish=finish;
  if(usage) record.usage={input:usage.prompt_tokens,cached:usage.prompt_tokens_details?.cached_tokens??null,
    output:usage.completion_tokens,thinking:usage.completion_tokens_details?.reasoning_tokens??null,cost:usage.cost??null};
  const usable=complete && ['STOP','stop'].includes(finish);
  return {data:{candidates:[{finishReason:finish,content:{parts:[{text:usable?answer:''}]}}]}};
}
async function run(name,inputs) {
  const history=[{sender:'bot',message:'Namaste ji\nbataye kya dekhna hai'}];
  let sync,record;
  const generate=fixture(async (url,body,opts)=>{
    const call={};
    record.calls.push(call);
    return stream(url,body,opts,call);
  },
    {FREE_CHAT_ENGINE:process.env.FREE_CHAT_ENGINE,GEMINI_API_KEY:'',GEMINI_API_KEY_CONSULT:router?'synthetic-transport':key},async()=>chart);
  for(const [i,lines] of inputs.entries()) {
    history.push(...lines.map(message=>({sender:'me', message})));
    const body=sync?{...sync,delta:history.slice(sync.offset)}:{history};
    const snapshot=sessions.read(customer,body);
    record={engine:process.env.FREE_CHAT_ENGINE==='v3'?'v3':'v4',calls:[],model,name,turn:i+1,lines,sessionHit:!!sync,fullBytes:Buffer.byteLength(JSON.stringify({history})),
      sentBytes:Buffer.byteLength(JSON.stringify({...body,sessionV3:true}))};
    if (nextRequest>Date.now()) await new Promise(done=>setTimeout(done,nextRequest-Date.now()));
    const started=Date.now();
    const r=await generate({config:{instructions:DEFAULT_PERSONA_STYLE,sendProfile:name==='chart-fixture',temperature:0.8,models:[model]},
      history:snapshot.history,customer,secondsLeft:i===3?36:270-i*65,affinity:snapshot.affinity,notebook:snapshot.notebook,
      personaName:'Astrowani',personaGender:'female',opening:false,onlyTier:'consult',ignoreBlocks:true});
    record.elapsed=Date.now()-started;
    const attempts=r.attempts.filter(a=>!a.skipped);
    const measured=[];
    for(const [index,a] of attempts.entries()) {
      const call=record.calls[index];
      const usage=a.usage || call.usage;
      if(usage) measured.push(usage);
      Object.assign(call,{role:a.role,ms:a.ms,ok:a.ok,reason:a.reason,usage});
    }
    record.usageComplete=measured.length===attempts.length;
    if(measured.length) {
      record.usage={};
      for(const field of ['input','cached','output','thinking','cost']) {
        record.usage[field]=measured.every(u=>u[field]!=null) ? measured.reduce((n,u)=>n+u[field],0) : null;
      }
    }
    record.ms=attempts.reduce((n,a)=>n+a.ms,0);
    const last=record.calls.at(-1);
    const first=last?.usage?.firstMs ?? last?.firstMs;
    if(first!=null && last.role==='voice') record.firstMs=record.ms-last.ms+first;
    record.status=last?.status;
    record.source=r.fallback?'fallback':r.model.startsWith('local:')?'local':'model';
    if(r.fallback) record.failure=r.reason;
    else sync=sessions.save(snapshot,r.affinity);
    record.reply=r.reply || (await mobile).getOfflineFreeChatReply(history);
    history.push({sender:'bot',message:record.reply});
    console.log(JSON.stringify(record));
  }
}
(async()=>{
  const subset=process.argv.slice(4).filter(arg=>!arg.startsWith('--'));
  if (subset.some(name=>!Object.hasOwn(cases,name))) throw Error('Unknown case');
  for(const [name,inputs] of Object.entries(cases)) {
    if(!subset.length || subset.includes(name)) await run(name,inputs);
  }
})().catch(e=>{
  console.error('Benchmark failed',e.name);process.exitCode=1;
});
