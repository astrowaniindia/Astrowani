const test = require('node:test');
const assert = require('node:assert/strict');
const {createSessions} = require('../src/freeChatSessions');
const {usageFor} = require('../src/freeChatUsage');
const {readGeminiStream} = require('../src/freeChatStream');
const generate = require('./freeChatHarness').v3;
const load = require('../../astrowani_customer-main/scripts/loadFreeChatUtility');
const customer = {id:'one'};
const msg=(message,sender='me')=>({sender,message});
test('cursor is scoped to the customer, append position and TTL',()=>{
  let time=0;
  const cache=createSessions({limit:2,now:()=>time});
  const snap=cache.read(customer,{history:[msg('interview ho gaya')]});
  const cursor=cache.save(snap,{model:'a',tier:'free'});
  const request={...cursor,delta:[msg('result kab') ]};
  assert.equal(cache.read({id:'two'},request),null);
  assert.equal(cache.read(customer,{...request,offset:3}),null);
  const next=cache.read(customer,request);
  assert.deepEqual(next.history.map(m=>m.message),['interview ho gaya','result kab']);
  assert.equal(next.affinity.model,'a');
  cache.save(next);
  assert.equal(cache.read(customer,request),null);
  const expired={...cache.save(snap),delta:[]};
  time=601000;
  assert.equal(cache.read(customer,expired),null);
});
test('mobile sends only visible changes and repairs a cache miss once',async()=>{
  const {sendConversation}=await load('freeChatSync.js');
  const ref={current:null};
  let cache=createSessions();
  const sent=[];
  const post=async body=>{
    sent.push(body);
    const item=cache.read(customer,body);
    return item ? cache.save(item) : {resync:true};
  };
  const h=[msg('one')];
  await sendConversation(ref,h,post);
  h.push(msg('new detail'));
  await sendConversation(ref,h,post);
  assert.equal(sent[1].delta.length,1);
  assert.equal(sent[1].history,undefined);
  cache=createSessions();
  await sendConversation(ref,[...h,msg('three')],post);
  assert.equal(sent.length,4);
  assert.equal(sent[3].history.length,3);
  await sendConversation(ref,[msg('different thread')],post);
  assert.ok(sent.at(-1).history);
});
test('write acknowledgements tolerate concurrency and retry failed writes',async()=>{
  const {persistNewMessages}=await load('freeChatSync.js');
  const ref={current:0};
  let release;
  const first=persistNewMessages(ref,[1],()=>new Promise(resolve=>{release=resolve;}));
  await persistNewMessages(ref,[1,2],async()=>({success:true,saved:2}));
  release({success:true,saved:1});
  await first;
  await persistNewMessages(ref,[1,2,3],async()=>({success:true,saved:0}));
  assert.equal(ref.current,2);
  await persistNewMessages(ref,[1,2,3,4],async tail=>{
    assert.deepEqual(tail,[3,4]); return {success:true,saved:2};
  });
  assert.equal(ref.current,4);
});
test('usage accounts for cached input once and includes reasoning tokens',()=>{
  const usage=usageFor('gemini-3.5-flash',{promptTokenCount:2000,cachedContentTokenCount:1200,candidatesTokenCount:50,thoughtsTokenCount:10});
  assert.equal(usage.output,60);
  assert.equal(usage.cost,(800*1.5+1200*0.15+60*9)/1e6);
  assert.equal(usageFor('unknown',{promptTokenCount:10}).cost,null);
  assert.equal(usageFor('gemini-3.5-flash',undefined),null);
});
test('SSE preserves split UTF-8, excludes thoughts and refuses partial replies',async()=>{
  const bytes=Buffer.from('data: {"candidates":[{"content":{"parts":[{"text":"secret","thought":true},{"text":"जी"}]}}]}\r\n\r\ndata: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":51}}');
  const stream=Array.from(bytes,n=>Buffer.from([n]));
  const result=await readGeminiStream(stream,Date.now());
  assert.equal(result.candidates[0].content.parts[0].text,'जी');
  assert.equal(result.usageMetadata.promptTokenCount,51);
  assert.ok(result.firstMs>=0);
  const partial=await readGeminiStream([Buffer.from('data: {"candidates":[{"content":{"parts":[{"text":"unfinished"}]}}]}\n')],Date.now());
  assert.equal(partial.candidates[0].content.parts[0].text,'');
});
test('prompt prefix stays stable and the winning model/key is reused on a follow-up',async()=>{
  const sent=[];
  const ask=generate(async(url,b,opts)=>{
    sent.push({url,b,key:opts.headers['x-goog-api-key']});
    if(sent.length===1) throw Object.assign(Error('busy'),{response:{status:503}});
    return {data:{candidates:[{content:{parts:[{text:'acha ji'}]}}],usageMetadata:{promptTokenCount:680,candidatesTokenCount:3}}};
  });
  const args={customer,history:[msg('interview ho chuka hai')],secondsLeft:200,config:{models:['gemini-a','gemini-b'],temperature:0.7}};
  const a=await ask(args);
  assert.equal(a.attempts.at(-1).usage.input,680);
  await ask({...args,affinity:a.affinity,history:[...args.history,msg('acha ji','bot'),msg('selection ka kya hoga?')]});
  assert.equal(sent[2].key,sent[1].key);
  assert.equal(sent[2].url,sent[1].url);
  assert.deepEqual(sent[2].b.systemInstruction,sent[1].b.systemInstruction);
  assert.notEqual(sent[2].b.contents.at(-1).parts.at(-1).text,sent[1].b.contents.at(-1).parts.at(-1).text);
});
