const http=require('node:http')
const {buildSync}=require('esbuild')
const fixture=require('../freeChatHarness')
const {createSessions}=require('../../src/freeChatSessions')
const {DEFAULT_PERSONA_STYLE}=require('../../src/freeChatDirector')
const mobile=require('../../../astrowani_customer-main/scripts/loadFreeChatUtility')('freeChatFallback.js')
const port=4174, host='127.0.0.1', origin='http://'+host+':'+port
const files=buildSync({entryPoints:['chat.jsx'],bundle:true,minify:true,write:false,outdir:'out',
  loader:{'.woff2':'dataurl'},define:{'process.env.NODE_ENV':'"production"'}}).outputFiles
const cache=createSessions()
const customer={id:'sandbox'}
const key=process.env.GEMINI_API_KEY_CONSULT
const generate=fixture(async(url,body,options)=>{
 const r=await fetch(url,{method:'POST',headers:options.headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(options.timeout)})
 if(r.ok && options.responseType==='stream')return {data:r.body}
 const data=await r.json()
 if(!r.ok) throw Object.assign(Error('provider'),{response:{status:r.status,data}})
 return {data}
},{GEMINI_API_KEY:'',GEMINI_API_KEY_CONSULT:key||'',FREE_CHAT_ENGINE:'v4'},
 async()=> 'Customer natal D1 placements from Jyotisham: [{"planet":"Venus","sign":"Libra","house":7},{"planet":"Moon","sign":"Cancer","house":4}]. No timing, dasha or transits supplied.')
async function turn(body){
 const snap=cache.read(customer,body)
 if(!snap)return {resync:true}
 const start=Date.now()
 const r=await generate({...snap,customer,opening:false,secondsLeft:body.late?35:225,onlyTier:'consult',
  personaName:'Acharya Priya',personaGender:'female',config:{sendProfile:body.chart===true,instructions:DEFAULT_PERSONA_STYLE,
  models:['gemini-3.5-flash-lite','gemini-3.1-flash-lite'],temperature:0.8}})
 const reply=r.reply || (await mobile).getOfflineFreeChatReply(snap.history)
 const calls=r.attempts.filter(a=>!a.skipped)
 const analysis=calls.find(a=>a.role==='analyst')
 return {reply,sync:cache.save(snap,r.affinity),metrics:{source:r.model?.startsWith('local:')?'Local':r.model?.split(' ')[0]||'Offline fallback',
  elapsed:Date.now()-start,session:snap.id?'Reused':'Fresh',analyst:analysis?(analysis.ok?'Updated':analysis.reason):'Skipped',
  cached:calls.some(a=>a.usage)?calls.reduce((n,a)=>n+(a.usage?.cached||0),0):null,reason:r.reason}}
}
http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 res.setHeader('Content-Security-Policy',"default-src 'self'; font-src data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
 const send=(status,data,type='application/json')=>{res.writeHead(status,{'Content-Type':type+'; charset=utf-8'});res.end(data)}
 if(req.headers.host!==host+':'+port)return send(403,'{}')
 if(req.method==='GET'){
  if(req.url==='/')return send(200,'<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width,initial-scale=1"><title>Astrowani · Chat playground</title><link rel="stylesheet" href="/chat.css"><div id="root"></div><script src="/chat.js"></script>','text/html')
  for(const ext of ['js','css'])if(req.url==='/chat.'+ext)return send(200,files.find(f=>f.path.endsWith('.'+ext)).contents,ext==='js'?'text/javascript':'text/css')
  return send(404,'{}')
 }
 if(req.method!=='POST'||req.url!=='/turn'||req.headers.origin!==origin||req.headers['content-type']!=='application/json')return send(403,'{}')
 try{
  let text=''
  for await(const chunk of req.setEncoding('utf8')){text+=chunk;if(text.length>160000)return send(413,'{}')}
  const body=JSON.parse(text)
  const msgs=body.cursor?body.delta:body.history
  if(!Array.isArray(msgs)||msgs.at(-1)?.sender!=='me'||!msgs.at(-1)?.message?.trim())return send(400,'{}')
  send(200,JSON.stringify(await turn(body)))
 }catch{send(500,'{}')}
}).listen(port,host,()=>console.log(origin,key?'V4 ready':'Offline only'))
