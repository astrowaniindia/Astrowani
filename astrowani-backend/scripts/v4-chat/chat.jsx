import React,{useState,useEffect,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import {ChatProvider,useThread,openAIAdapter} from '@openuidev/react-headless'
import {Sun,Heart,BriefcaseBusiness,Orbit,MessagesSquare,SendHorizontal,Plus,ChevronRight,Activity,SlidersHorizontal,Download,MoonStar,Clock3,CheckCheck} from 'lucide-react'
import '@fontsource-variable/manrope'
import './style.css'

const hello='Namaste ji 🙏\nBataye kya dekhna hai?'
const scenarios=[
 [Heart,'Love & marriage','meri shaadi kab hogi? ek rishta aaya hai'],
 [BriefcaseBusiness,'Career & exams','tier 2 de diya hai, selection hoga kya?'],
 [MessagesSquare,'Relationship','usne mujhe block kr diya, wapas aayega kya?'],
 [Orbit,'Kundli reading','meri kundli me shukra kaha hai?']]
function engine(config,update){
 let sync
 return {streamProtocol:openAIAdapter(),async send({messages,signal}){
  const history=[{sender:'bot',message:hello},...messages.filter(m=>m.content).map(m=>({sender:m.role==='user'?'me':'bot',message:m.content}))]
  async function request(change){
   const r=await fetch('/turn',{method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({...change,...config.current})})
   if(!r.ok)throw Error('Could not reach the V4 tester')
   return r.json()
  }
  let data=await request(sync?{...sync,delta:history.slice(sync.offset)}:{history})
  if(data.resync)data=await request({history})
  if(signal.aborted)throw signal.reason
  sync=data.sync
  update(data.metrics)
  const event=JSON.stringify({id:crypto.randomUUID(),object:'chat.completion.chunk',choices:[{index:0,delta:{role:'assistant',content:data.reply},finish_reason:null}]})
  return new Response('data: '+event+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})
 }}
}
function Sky(){
 return <svg className="sky" viewBox="0 0 800 550" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
 <g fill="none" stroke="#ca935b" strokeWidth=".9">
 {[100,114,128,200,235].map(r=><circle key={r} cx="410" cy="460" r={r} strokeDasharray={r===128?'2 5':undefined}/>)}
 {Array.from({length:72},(_,i)=><path key={i} transform={'rotate('+i*5+' 410 460)'} d={'M410 346v-'+(i%3?8:24)}/>)}
 <path fill="#ebbe85" d="M410 334Q401 431 315 460Q401 469 410 548Q419 469 505 460Q419 431 410 334"/>
 <path d="M520 175l50 -40 52 24 45 -72 58 44M78 278l79 40 63 -49 -41 -46"/>
 </g>
 {Array.from({length:75},(_,i)=><path key={i} fill="#bb813d" transform={'translate('+((113*i*i+31*i)%798)+' '+(127*i%490)+') scale('+(i%5?.26:.97)+')'} d="M0 -9 Q1 0 8 0 Q1 1 0 9 Q-1 1 -8 0 Q-1 0 0 -9"/>)}
 <path fill="#eccca9" d="M0 420L108 382 280 467 355 439 510 491 639 399 727 428 800 380V550H0Z"/>
 <path fill="#d19874" d="M0 450L120 471 180 447 329 506 490 490 618 523 800 439V550H0Z"/>
 </svg>
}
function Chat({config,metrics,reset}){
 const {messages,isRunning,processMessage,threadError}=useThread()
 const [draft,set]=useState(''),[opts,change]=useState(config.current)
 const scroll=useRef(),input=useRef()
 const modify=o=>{config.current={...opts,...o};change(config.current)}
 useEffect(()=>{scroll.current.scrollTop=scroll.current.scrollHeight},[messages,isRunning])
 const turns=messages.filter(m=>m.role==='user').length
 function send(e){
  e.preventDefault()
  if(!draft.trim()||isRunning)return
  processMessage({role:'user',content:draft.trim()})
  set('');input.current.focus()
 }
 function download(){
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([[{role:'assistant',content:hello},...messages].map(m=>m.role+' — '+m.content).join('\n\n')],{type:'text/plain'}))
  link.download='astrowani-v4.txt';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)
 }
 return <>
 <header><div><Sun size={31}/>Astrowani<span>Chat playground</span><button disabled={isRunning} onClick={reset}><Plus size={17}/>New chat</button></div></header>
 <main>
 <section>
 <div className="person"><div className="avatar"><MoonStar size={26}/></div><div><strong>Acharya Priya</strong><small>AI astrologer</small></div><b>Free chat V4</b><button title="Download transcript" aria-label="Download transcript" onClick={download}><Download size={19}/></button></div>
 <div className="space"><Sky/><div className="scroll" ref={scroll}>
 <div className="date">Today</div>
 {[{id:'hello',content:hello},...messages].map(m=>m.content&&<div className={'row '+m.role} key={m.id}><div className="bubble">{m.content}{m.role==='user'&&<CheckCheck size={14}/>}</div></div>)}
 {isRunning&&<div className="bubble waiting">Priya is typing…</div>}
 {threadError&&<div role="alert">Connection failed. Check the local server and resend.</div>}
 </div></div>
 <form onSubmit={send}><div className="field"><textarea rows="1" ref={input} value={draft} aria-label="Chat message" placeholder="Type your message…" maxLength={600} onChange={e=>set(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing)send(e)}}/><button aria-label="Send message" disabled={!draft.trim()||isRunning}><SendHorizontal size={21}/></button></div></form>
 </section>
 <aside>
 <article><h3><SlidersHorizontal/>Test settings</h3>
 {[[Orbit,'Sample kundli','Venus in Libra · 7th house','chart'],[Clock3,'Closing phase','Simulate 35 seconds left','late']].map(([Icon,label,help,k])=><button className="setting" role="switch" aria-checked={opts[k]} key={k} disabled={isRunning} onClick={()=>modify({[k]:!opts[k]})}><Icon/><div>{label}<small>{help}</small></div><i/></button>)}</article>
 <article><h3><MessagesSquare/>Try a scenario</h3>
 {scenarios.map(([Icon,label,text],i)=><button key={label} disabled={isRunning} className="scenario" onClick={()=>{if(i===3)modify({chart:true});set(text);input.current.focus()}}><Icon/>{label}<ChevronRight/></button>)}</article>
 <article><h3><Activity/>Last reply<span>{turns} {turns===1?'turn':'turns'}</span></h3>
 {Object.entries({'Source':metrics?.source,'Response time':metrics&&(metrics.elapsed/1000).toFixed(2)+' s','Session':metrics?.session,'Analyst':metrics?.analyst,'Cached tokens':metrics?.cached,...(metrics?.reason?{'Reason':metrics.reason}:{})}).map(([k,v])=><div className="stat" key={k}>{k}<strong>{v??'—'}</strong></div>)}</article>
 </aside>
 </main><footer>Local test session · Messages go to Gemini. Use fictional details.</footer></>
}
function Session({reset}){
 const config=useRef({chart:false,late:false})
 const [metrics,update]=useState(null)
 const [llm]=useState(()=>engine(config,update))
 return <ChatProvider llm={llm}><Chat {...{metrics,config,reset}}/></ChatProvider>
}
function App(){const [n,next]=useState(0);return <Session key={n} reset={()=>next(n+1)}/>}
createRoot(document.getElementById('root')).render(<App/>)
