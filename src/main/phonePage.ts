/** The phone companion page: one self-contained file, no external requests. */
export const PHONE_PAGE = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0d1117"><title>Lorca</title>
<style>
:root{--bg:#0d1117;--panel:#151b23;--line:#263040;--text:#d6dde6;--muted:#8591a0;--accent:#7ee0c3;--warn:#f2cc60;--danger:#ff6b6b}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;padding-bottom:env(safe-area-inset-bottom)}
header{position:sticky;top:0;background:var(--panel);border-bottom:1px solid var(--line);padding:12px 14px;display:flex;align-items:center;gap:10px;z-index:2}
header b{flex:1}.logo{width:12px;height:12px;border-radius:3px;background:var(--accent)}
button{font:inherit;color:var(--text);background:#1d2531;border:1px solid var(--line);border-radius:8px;padding:9px 12px}
button.primary{background:#1f6f5c;border-color:#2a8a73}
.proj{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.8px;padding:14px 14px 4px}
.s{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line)}
.s .t{flex:1;min-width:0}.s .t div:first-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pill{font-size:12px;border-radius:10px;padding:2px 8px;border:1px solid var(--line);color:var(--muted)}
.working{color:var(--accent);border-color:var(--accent)}.waiting{color:var(--danger);border-color:var(--danger)}.done{color:var(--warn);border-color:var(--warn)}
.muted{color:var(--muted);font-size:12.5px}
pre{margin:0;padding:10px 12px;font:12px/1.35 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word;background:#0a0e13;min-height:40vh;max-height:52vh;overflow:auto;border-bottom:1px solid var(--line)}
.bar{display:flex;gap:6px;padding:8px 10px;flex-wrap:wrap}.bar button{flex:1}
.send{display:flex;gap:6px;padding:0 10px 10px}.send input{flex:1;font:inherit;color:var(--text);background:#0a0e13;border:1px solid var(--line);border-radius:8px;padding:10px}
.sc{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:0 10px 16px}.sc button{text-align:left;font-size:13.5px}
.msg{background:#2a1517;color:#ffb3b3;padding:8px 12px;font-size:13px}
.empty{padding:40px 20px;text-align:center;color:var(--muted)}
</style></head><body>
<header><span class="logo"></span><b id="h">Lorca</b><button id="back" hidden>Back</button></header>
<div id="err" class="msg" hidden></div><main id="app"><div class="empty">Connecting…</div></main>
<script>
const app=document.getElementById('app'),err=document.getElementById('err'),back=document.getElementById('back'),h=document.getElementById('h');
const fromHash=new URLSearchParams(location.hash.slice(1)).get('t');
if(fromHash){try{localStorage.setItem('podToken',fromHash)}catch(e){}history.replaceState(null,'',location.pathname)}
let token=fromHash;try{token=token||localStorage.getItem('podToken')}catch(e){}
let deviceId='';try{deviceId=localStorage.getItem('podDevice')||'';if(!deviceId){deviceId=(crypto.randomUUID?crypto.randomUUID():String(Math.random()).slice(2)+Date.now());localStorage.setItem('podDevice',deviceId)}}catch(e){deviceId='dev-'+Date.now()}
const deviceName=(navigator.platform||'Phone').slice(0,30);
let pending=false,readOnly=false;
let state={projects:[],sessions:[]},current=null,shortcuts=[];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const label={working:'working',waiting:'needs you',done:'finished',idle:'ready',starting:'starting',exited:'closed'};
function showErr(m){err.textContent=m;err.hidden=!m}
async function api(path,body){const r=await fetch(path,{method:body?'POST':'GET',headers:{'x-pod-token':token||'','x-pod-device':deviceId,'x-pod-device-name':deviceName,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});const j=await r.json().catch(()=>({}));if(r.status===403&&j.pending){pending=true;render();throw new Error('__pending')}if(!r.ok)throw new Error(j.error||('Error '+r.status));pending=false;return j}
async function load(){try{state=await api('/api/state');readOnly=!!state.readOnly;showErr('');render()}catch(e){if(e.message!=='__pending')showErr(e.message)}}
function cost(u){return u&&u.costUsd!=null?' · $'+u.costUsd.toFixed(2):''}
function render(){
 if(pending){app.innerHTML='<div class="empty">Waiting for approval on your computer.<br><br>Open Lorca and approve this device, then it will connect.</div>';h.textContent='Lorca';back.hidden=true;return}
 if(current){const s=state.sessions.find(x=>x.id===current);if(!s){current=null;return render()}
  h.textContent=s.title;back.hidden=false;const st=s.status&&s.status.state||'idle';
  const pre=document.getElementById('out');const atBottom=!pre||pre.scrollTop+pre.clientHeight>=pre.scrollHeight-20;
  if(!pre){
  const controls=readOnly?'<div class="muted" style="padding:10px 12px">Read-only: you can watch but not type.</div>':'<div class="bar"><button data-k="enter">Enter</button><button data-k="up">Up</button><button data-k="down">Down</button><button data-k="esc">Esc</button></div><form class="send" id="f"><input id="t" placeholder="Message the agent" autocomplete="off"><button class="primary">Send</button></form><div class="sc" id="sc"></div>';
  app.innerHTML='<div class="s"><span class="pill '+st+'" id="st"></span><span class="muted" id="msg"></span></div><pre id="out"></pre>'+controls;
  if(!readOnly){
   document.getElementById('f').onsubmit=async ev=>{ev.preventDefault();const t=document.getElementById('t');if(!t.value.trim())return;try{await api('/api/send',{sessionId:current,text:t.value});t.value=''}catch(e){showErr(e.message)}};
   app.querySelectorAll('[data-k]').forEach(b=>b.onclick=()=>api('/api/send',{sessionId:current,key:b.dataset.k}).catch(e=>showErr(e.message)));
   api('/api/shortcuts?session='+current).then(list=>{shortcuts=list;document.getElementById('sc').innerHTML=list.slice(0,24).map(x=>'<button data-s="'+esc(x.id)+'">'+esc(x.label)+'</button>').join('');
    document.querySelectorAll('[data-s]').forEach(b=>b.onclick=async()=>{const sc=shortcuts.find(x=>x.id===b.dataset.s);let a='';if(sc&&sc.argsPrompt){a=prompt(sc.argsPrompt)||'';}try{await api('/api/shortcut',{sessionId:current,shortcutId:b.dataset.s,args:a})}catch(e){showErr(e.message)}})}).catch(()=>{})}}
  document.getElementById('st').textContent=label[st]||st;document.getElementById('st').className='pill '+st;
  document.getElementById('msg').textContent=(s.status&&s.status.message||'')+cost(s.usage);
  const out=document.getElementById('out');out.textContent=s.lines.join('\\n');if(atBottom)out.scrollTop=out.scrollHeight;return}
 h.textContent='Lorca';back.hidden=true;
 if(!state.sessions.length){app.innerHTML='<div class="empty">No agents are running in Lorca.</div>';return}
 app.innerHTML=state.projects.map(p=>{const ss=state.sessions.filter(s=>s.projectId===p.id);if(!ss.length)return'';
  return '<div class="proj">'+esc(p.name)+'</div>'+ss.map(s=>{const st=s.status&&s.status.state||'idle';
   return '<div class="s" data-id="'+s.id+'"><div class="t"><div>'+esc(s.title)+'</div><div class="muted">'+esc(s.branch||'')+cost(s.usage)+'</div></div><span class="pill '+st+'">'+esc(label[st]||st)+'</span></div>'}).join('')}).join('');
 app.querySelectorAll('[data-id]').forEach(el=>el.onclick=()=>{current=el.dataset.id;app.innerHTML='';render();window.scrollTo(0,0)})}
back.onclick=()=>{current=null;app.innerHTML='';render()};
if(!token){showErr('Open this page by scanning the QR code in Lorca > Settings > Phone.')}else{
 load();setInterval(load,2500);
 try{const ev=new EventSource('/api/events?t='+encodeURIComponent(token)+'&d='+encodeURIComponent(deviceId));ev.addEventListener('status',()=>load());
  ev.addEventListener('status',e=>{const s=JSON.parse(e.data);if(s.state==='waiting'&&navigator.vibrate)navigator.vibrate(200)})}catch(e){}}
</script></body></html>`
