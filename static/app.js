'use strict';
const $ = id => document.getElementById(id);
let token = sessionStorage.getItem('desk_token') || '';
let priorState = null;
let observedBreak = false;
let priorDistance = null;
let loading = false;
const stateNames = {unknown:'Unknown', away:'Away', working:'Working', break_due:'Break due', break_detected:'Break detected'};
function notify(message) { $('message').textContent = message; $('message').hidden = !message; }
async function api(path, options = {}) {
  const res = await fetch(path, {...options, headers: {'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json', ...(options.headers || {})}});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
function setConnected(connected) { $('login').hidden = connected; $('dashboard').hidden = !connected; }
function status(text, type = '') { $('connection').textContent = text; $('connection').className = `pill ${type}`; }
function elapsed(seconds) { seconds = Math.max(0, Math.floor(seconds)); const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), sec = seconds % 60; return h ? `${h}h ${m}m ${sec}s` : `${m}m ${sec}s`; }
function drawChart(readings) {
  const canvas = $('chart'), ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, left = 45, right = w - 20, top = 20, bottom = h - 35;
  ctx.clearRect(0,0,w,h); ctx.strokeStyle = '#edf1ed'; ctx.lineWidth = 1;
  for(let i=0;i<=4;i++){let y=top+(bottom-top)*i/4;ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(right,y);ctx.stroke();}
  if (!readings.length) { $('chart-note').textContent = 'Waiting for sensor data.'; return; }
  const minT = readings[0].received_at, maxT = readings[readings.length-1].received_at, span = Math.max(1, maxT-minT);
  const series = [{key:'distance_cm', color:'#4b8564'}, {key:'light', color:'#d5ad6a'}];
  let notes=[];
  for(const s of series){const values=readings.map(r=>r[s.key]).filter(v=>v!==null); if(!values.length)continue;const max=Math.max(...values,1);notes.push(`${s.key==='light'?'Light':'Distance'} scale: 0–${Math.ceil(max)}${s.key==='light'?'':' cm'}`);ctx.strokeStyle=s.color;ctx.lineWidth=3;ctx.beginPath();let started=false;for(const r of readings){if(r[s.key]===null){started=false;continue;}let x=left+(r.received_at-minT)/span*(right-left),y=bottom-r[s.key]/max*(bottom-top);if(!started){ctx.moveTo(x,y);started=true;}else ctx.lineTo(x,y);ctx.moveTo(x+3,y);ctx.arc(x,y,2,0,Math.PI*2);ctx.moveTo(x,y);}ctx.stroke();}
  $('chart-note').textContent = notes.join(' · ') + ` · ${readings.length} samples (latest 1,000 maximum)`;
}
function render(data) {
  const latest = data.latest;
  const list = $('commands'); list.replaceChildren();
  if (!data.commands.length) list.textContent='No commands yet.';
  for (const c of data.commands) {const row=document.createElement('div');row.className='command-row';row.textContent=`${new Date(c.created_at*1000).toLocaleString()} · ${c.kind}: ${String(c.value)} · ${c.status}${c.result ? ' — '+c.result : ''}`;list.append(row);}
  if (!latest) { status('Waiting for device'); drawChart([]); return; }
  const age = Math.max(0,data.now-latest.received_at), live = age <= 30;
  status(live ? 'Device online' : `Last seen ${age}s ago`, live ? 'live' : 'stale');
  $('distance').textContent = latest.distance_cm == null ? '—' : `${latest.distance_cm} cm`;
  $('motion').textContent = latest.motion == null ? '—' : latest.motion ? 'Detected' : 'None';
  $('light').textContent = latest.light == null ? '—' : String(latest.light);
  $('state').textContent = stateNames[latest.state] || 'Unknown';
  const work = latest.work_interval_seconds == null ? `${elapsed(latest.work_seconds)} worked` : `Focus: ${elapsed(latest.work_seconds)} / ${elapsed(latest.work_interval_seconds)}`;
  const inBreak = latest.state === 'break_due' || latest.state === 'break_detected';
  const breakTime = latest.break_duration_seconds == null ? '' : inBreak ? ` · Break: ${elapsed(Math.max(0, latest.break_duration_seconds - latest.break_elapsed_seconds))} remaining` : ` · Break length: ${elapsed(latest.break_duration_seconds)}`;
  $('session').textContent = `${work}${breakTime} · ${live ? 'last reading' : 'stale'}`;
  for(const k of ['led','buzzer','servo']) $(`${k}-status`).textContent = `Reported: ${latest[k] ? (k==='servo'?'break':'on') : (k==='servo'?'work':'off')}`;
  
  if (live) {
    let announcement = '';
    const state = latest.state;
    const distance = latest.distance_cm;
    const near = distance != null && distance >= 2 && distance <= 80;
    const far = distance != null && distance > 80;
    const wasNear = priorDistance != null && priorDistance >= 2 && priorDistance <= 80;
    const wasFar = priorDistance != null && priorDistance > 80;
    const inBreak = state === 'break_due' || state === 'break_detected';
    const wasInBreak = priorState === 'break_due' || priorState === 'break_detected';
    if (priorState) {
      if (state === 'break_due' && !wasInBreak) {
        observedBreak = true;
        announcement = 'It is time to take a break.';
      } else if (state === 'break_detected' && !wasInBreak) {
        observedBreak = true;
        announcement = 'Your break has started.';
      } else if (state === 'break_detected' && priorState === 'break_due' && far) {
        observedBreak = true;
        announcement = 'Your break has started.';
      } else if (inBreak && wasInBreak && near && wasFar) {
        announcement = 'Break paused. Please stand up again.';
      } else if (inBreak && wasInBreak && far && wasNear) {
        announcement = 'Break resumed.';
      } else if (state === 'away' && wasInBreak && observedBreak) {
        observedBreak = false;
        announcement = 'Your break has ended.';
      } else if (state === 'working' && priorState !== 'working') {
        observedBreak = false;
        announcement = 'Focus time has started.';
      }
    }
    if (announcement && $('voice').checked && 'speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(announcement));
    priorState = state;
    priorDistance = distance;
  } else { priorState = null; priorDistance = null; observedBreak = false; }
  drawChart(data.readings);
  let transitions = 0; for(let i=1;i<data.readings.length;i++) if(data.readings[i].state === 'break_detected' && data.readings[i-1].state !== 'break_detected') transitions++;
  const values = data.readings.map(r=>r.distance_cm).filter(v=>v!==null);
  $('analysis').textContent = `${data.readings.length} samples · ${transitions} observed transitions to break detected · ${values.length ? `average distance ${(values.reduce((a,b)=>a+b,0)/values.length).toFixed(1)} cm` : 'no distance readings'}. Results cover only the samples shown and may miss events.`;
}
async function refresh(){if(!token||loading)return; loading=true;try{const data=await api(`/api/dashboard?hours=${$('hours').value}`);setConnected(true);notify('');render(data);}catch(e){status('Connection error','stale');notify(e.message);if(e.message==='Unauthorized'){document.dispatchEvent(new Event('desk-disconnect'));sessionStorage.removeItem('desk_token');token='';setConnected(false);alert('Invalid dashboard token.');}}finally{loading=false;}}
async function command(kind,value){try{await api('/api/commands',{method:'POST',body:JSON.stringify({kind,value})});notify('Command queued. It is not complete until the device acknowledges it.');await refresh();}catch(e){notify(e.message);}}
$('login-form').addEventListener('submit',e=>{e.preventDefault();token=$('token').value;sessionStorage.setItem('desk_token',token);$('token').value='';refresh();});
$('logout').addEventListener('click',()=>{document.dispatchEvent(new Event('desk-disconnect'));token='';sessionStorage.removeItem('desk_token');priorState=null;priorDistance=null;observedBreak=false;setConnected(false);status('Not connected');});
$('hours').addEventListener('change',refresh);
document.querySelectorAll('[data-kind]').forEach(b=>b.addEventListener('click',()=>command(b.dataset.kind,b.dataset.value==='true')));
$('interval-form').addEventListener('submit',e=>{e.preventDefault();command('interval_minutes',Number($('interval').value));});
$('voice').addEventListener('change',()=>{if($('voice').checked && !('speechSynthesis' in window)) notify('Speech is not supported by this browser.');});
setConnected(Boolean(token));if(token)refresh();setInterval(refresh,1000);
