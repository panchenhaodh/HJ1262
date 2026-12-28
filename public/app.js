import {sequenceUI} from './sequence.js';
import './record-print.js';
import './result-layout.js';
import {recordDesk} from './record-desk.js';
import {archiveDesk} from './archive-desk.js';
import {rosterDesk} from './roster.js';
const $=selector=>document.querySelector(selector);
const main=$('#main'), modal=$('#dialog');
const paths={
  print:'M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6zM17 11.5h1',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  screens:'M3 4h18v13H3zM12 17v3M8 20h8M9 4v13M15 4v13M3 10h18',
  archive:'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  chart:'M4 21h16M5 17v-5m6 5V5m6 12V9M4 8l5-5 5 3 5-4',
  user:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2',
  users:'M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M17 5a4 4 0 0 1 0 7m2 2a5 5 0 0 1 3 5v1',
  arrow:'M4 12h16m-7-7 7 7-7 7',back:'M20 12H4m7-7-7 7 7 7',
  link:'M14 4h6v6m0-6-10 10M10 5H4v15h15v-6',
  plus:'M12 4v16M4 12h16',flask:'M9 3h6m-5 0v7L3.8 19A1.5 1.5 0 0 0 5 21h14a1.5 1.5 0 0 0 1.2-2L14 10V3M8 14h8',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.5',
  check:'m4 12 5 5L20 6',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
  play:'M6 4v16l14-8z',down:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  air:'M3 8h10a3 3 0 1 0-3-3M3 12h16a2 2 0 1 0-2-2M3 16h11a3 3 0 1 1-3 3',
  radio:'M3 16a5 5 0 1 0 5-5M10 8A8 8 0 0 1 18 16M10 3a13 13 0 0 1 13 13M3 3l18 18',
  factory:'M3 21V10l6-3v5l6-4v4l3-1V3h3v18zM7 16v1m5-1v1m5-1v1',
  calendar:'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 14h2m4 0h2m-8 3h2',
  phone:'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2M11 18h2',
  layers:'m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5'
};
function icon(name){return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;}
document.querySelectorAll('[data-icon]').forEach(el=>el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon)));
const types={ambient:'环境空气',fugitive:'无组织排放',source:'固定污染源废气'};
const phase={ready:'待配气',open:'嗅辨中',paused:'异常暂停',finished:'已完成',review:'待复核',stopped:'已终止'};
const phaseTag=e=>`<span class="tag ${e.phase}">${phase[e.phase]}</span>`;
const conf={sure:'肯定',guess:'猜测'};
const inventory=[1,2,3,4,5,6];
const two=n=>String(n).padStart(2,'0');
const fmt=(n,d=2)=>Number.isFinite(n)?n.toFixed(d):'—';
const esc=v=>String(v??'').replace(/[<>&"']/g,x=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[x]));
const datePart=d=>d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate());
const time=d=>d?new Date(d).toLocaleTimeString('zh-CN',{hour12:false}):'—';
const stamp=d=>d?datePart(new Date(d))+' '+time(d):'—';
const final=e=>['finished','stopped','review'].includes(e.phase);
const total=e=>e.tasks.filter(t=>t.choice).length;
const amount=d=>Number((3000/d).toPrecision(6))+' mL';
const value=r=>r?.value!=null?esc(r.qualifier)+r.value:'—';
const gateway=location.pathname==='/admin/';
const httpTrial=gateway&&location.origin==='http://hj1262.lab.example:64443';
const lanTest=gateway&&location.protocol==='http:'&&!httpTrial;
const publicTest=httpTrial||(gateway&&location.hostname.endsWith('.trycloudflare.com'));
// 单端口测试的判定师和六个工位共用浏览器连接池，避免多个标签页占满长连接。
const polling=lanTest||publicTest;
const endPoint=i=>gateway?'/seat/'+i+'/':'http://'+location.hostname+':'+state.ports[i]+'/';
if(gateway){
  $('#logout').hidden=lanTest;
  const mode=$('#mode');
  if(httpTrial){
    mode.textContent='HTTP 明文测试 · 仅用模拟数据';
    mode.className='tag paused';
    const warning=document.createElement('div');
    warning.className='wrap';
    warning.append(mode);
    main.before(warning);
  }else{
    mode.textContent=publicTest?'公网临时测试 · 仅用模拟数据':lanTest?'内网模拟 · 免登录 · 仅供测试':'NAS 模拟 · 仅供测试';
  }
}
const page=()=>location.hash.slice(1)||'queue';
let state, currentKey='', record=null, sampleTests, busy=false, online=false, noticeTimer, routeId=0;
let loginExpired=false;
const seq=sequenceUI({state:()=>state,request,update,icon,esc,types,phase,notify,stamp,stationList});
const staff=rosterDesk({main,modal,request,notify,update,title,icon,esc,roster:()=>state.roster});
const originals=recordDesk({esc,two,stamp,icon,modal,notify,request,update,endPoint,current:()=>state.current});
const archives=archiveDesk({main,modal,request,notify,title,table,icon,esc,types,stamp,phaseTag,value,
  historyRows:()=>state.history,currentRecord:()=>record});
function notify(message){
  clearTimeout(noticeTimer);
  $('#toast').textContent=message; $('#toast').hidden=false;
  noticeTimer=setTimeout(()=>$('#toast').hidden=true,3700);
}
async function request(path,body){
  const options=body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{};
  if(polling && path==='state') options.cache='no-store';
  const res=await fetch('./api/'+path,{...options,signal:AbortSignal.timeout(8000)});
  if(res.status===401){
    if(!loginExpired) location.reload();
    loginExpired=true;
    throw new Error('登录已失效');
  }
  const result=await res.json();
  if(!res.ok) throw new Error(result.error||'操作失败');
  return result;
}
async function send(action,params={},experiment=state.current){
  if(busy) return;
  busy=true;
  try {
    const next=await request(action,{id:experiment?.id,revision:experiment?.revision,...params});
    update(next);
    if(action==='archive') notify('已归档，可在「实验记录」中勾选打印');
    if(modal.open) modal.close();
  } catch(err) {
    notify(err.message==='Failed to fetch'?'连接中断，请核对当前状态后重试':err.message);
    if(!publicTest) {try {update(await request('state'));} catch {}}
  } finally {busy=false;}
}
function connected(flag) {
  online=flag;
  $('#network').textContent=flag?'已连接':'重新连接中';
  $('#network').classList.toggle('on',flag);
}
function update(data){
  const e=data.current;
  if(data.queueRevision<state?.queueRevision || data.roster.revision<state?.roster.revision ||
    (e && state?.current?.id===e.id && e.revision<state.current.revision)) return;
  const previous=state?.current,previousCount=state?.history.length,previousRoster=state?.roster.revision;
  state=data;
  $('nav [href="#home"]').hidden=!e;
  if(page()==='home' && !e){
    const back=previous?.sequenceId?'#queue/'+previous.sequenceId:'#queue';
    seq.resetList();
    history.replaceState(null,'',back);
    modal.close();
    window.scrollTo(0,0);
  }
  const key=[e?.id,e?.revision,state.history.length,state.queueRevision].join('/');
  seq.badge();
  const section=page().split('/')[0];
  if(!currentKey || currentKey!==key && ['home','queue'].includes(section) ||
    section==='history' && previousCount!==state.history.length ||
    section==='roster' && previousRoster!==state.roster.revision) render();
  else if(page()==='stations') updateControls();
  currentKey=key;
  updateOnline();
}
function updateOnline(){
  document.querySelectorAll('[data-online]').forEach(el=>{
    const live=state.online[Number(el.dataset.online)-1];
    el.textContent=live?'在线':'未连接';el.classList.toggle('on',live);
  });
  document.querySelectorAll('[data-count]').forEach(el=>el.textContent=state.online.filter(Boolean).length);
}
function title(text,side=''){
  return `<div class="line heading"><h1>${text}</h1>${side}</div>`;
}
function launch(extra=''){
  return `<a class="btn ${extra}" target="_blank" rel="noopener" href="#stations">${icon('screens')}六工位联调 ${icon('link')}</a>`;
}
function stationList(){
  return `<div class="card seatlist"><div class="line"><h2>嗅辨工位</h2><div class="muted"><strong data-count>0</strong> / 6 在线</div></div>
    <p>点击工位单独打开，或在同一屏模拟六人作答。${lanTest?'同一实验室内网可直接打开，请只使用模拟数据。':gateway?'各工位需单独登录。':''}</p>
    <div class="seats">${inventory.map(i=>`<a href="${endPoint(i)}" target="_blank" rel="noopener"><span class="tile">${icon('phone')}</span>
    <b>${two(i)} 号工位</b><span class="port">${gateway?endPoint(i):':'+state.ports[i]}</span><span class="status" data-online="${i}"></span>${icon('link')}</a>`).join('')}</div>
    ${launch('wide light')}</div>`;
}
function table(heads,rows){
  return `<div class="scroller"><table><thead><tr>${heads.map(h=>'<th>'+h+'</th>').join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(x=>'<td>'+x+'</td>').join('')}</tr>`).join('')}</tbody></table></div>`;
}
function mark(t) {
  return !t.choice?'—':t.correct?t.confidence==='guess'?'<span class="guess">△ 不明确</span>':'<span class="good">○ 正确</span>':'<span class="bad">× 错误</span>';
}
function turn(e){
  return e.type==='source'?'第 '+e.run+' 次实验':'第 '+e.round+' / 3 次嗅辨';
}
function control(e) {
  if(!e) return '<a class="btn primary" href="#queue">前往样品序列</a>';
  if(e.phase==='ready') return `<button class="primary" data-do="open">${icon('play')}开始嗅辨</button>`;
  if(e.phase==='open') return `<span class="live status on">已提交 ${total(e)} / ${e.tasks.length}</span>`;
  if(e.phase==='paused') return '<button class="primary" data-do="replace">处理异常</button>';
  if(page()==='stations') return '<a class="btn primary" href="#home">查看结果</a>';
  return `<button class="primary" data-do="archive">${icon('archive')}归档实验</button>`;
}
function seatsView(){
  return `<div id="simcontrol"></div><div class="frames">${inventory.map(i=>`<iframe title="${i} 号嗅辨工位" src="${endPoint(i)}?compact=1"></iframe>`).join('')}</div>`;
}
function updateControls(){
  if(!$('#simcontrol')) return;
  const e=state.current;
  $('#simcontrol').innerHTML=`<div class="line heading sim"><div class="line left"><h1>六工位联调</h1>
    ${e?phaseTag(e)+`<span class="simname">${esc(e.sample)}　·　${e.dilution} 倍　·　${turn(e)}</span>`:'<span class="muted">请从样品序列中选择样品，进入嗅辨</span>'}</div>
    <div class="actions">${e?'<a class="btn" href="#home" target="_blank" rel="noopener">当前嗅辨 '+icon('link')+'</a>':''}${control(e)}</div></div>`;
}
function taskTable(e) {
  const editable=e.phase==='ready', source=e.type==='source';
  return table(['嗅辨工位','气袋组','注入袋号','选择',...source?[]:['自信度'],'判定','提交时间'],
    e.tasks.map(t=>[
    `<a class="seatlink" target="_blank" rel="noopener" href="${endPoint(t.seat)}">${two(t.seat)} 号 ${icon('link')}</a><span class="status" data-online="${t.seat}"></span>`,
    `<b class="num">${t.blind}</b>`,editable?`<select data-key="${t.seat}" aria-label="${t.seat} 号工位注入袋">${['A','B','C'].map(k=>'<option '+(k===t.key?'selected':'')+'>'+k+'</option>').join('')}</select>`:`<b class="good">${t.key}</b>`,t.choice||'—',...source?[]:[conf[t.confidence]||'—'],t.issue?'<span class="bad">异常</span>':mark(t),time(t.submittedAt)
    ]));
}

function progress(e){
  const source=e.type==='source',done=final(e);
  const submitted=total(e),issue=e.tasks.find(t=>t.issue);
  const count=source?submitted:(e.round-1)*6+submitted;
  const target=source?e.tasks.length:18;
  let hint={ready:'核对气袋组和注入袋号后，开始本次嗅辨。',open:'等待工位提交答案，收齐后将自动汇总。',paused:issue?two(issue.seat)+' 号工位 · '+esc(issue.issue.reason):''}[e.phase];
  if(!done && e.phase==='ready') {
    if(source && e.run>1 && e.dilution===e.initial) hint=e.result.reason+'。';
    if(!source && e.round===1 && e.levels.length) hint='上一级 M = '+fmt(e.levels.at(-1).m)+'，大于 0.58。请按新倍数配气。';
  }
  return `<aside class="card pad progress">
    ${done?`<h2>${e.result?.status==='done'?'臭气浓度':'实验状态'}</h2>
      <div class="big">${e.result?.status==='done'?value(e.result)+' <small>无量纲</small>':phase[e.phase]}</div>`:
    `<div class="line"><h2>${source?'本级进度':'本级累计'}</h2>${phaseTag(e)}</div>
    <div class="big">${count} <small>/ ${target} 份</small></div>
    <div class="bar"><i style="width:${100*count/target}%"></i></div>`}
    <p class="explain">${done?esc(e.result?.reason):hint}</p>
    <div class="rowbtn">${control(e)}</div>${!done?launch('wide light'):''}
    <div class="faint">${icon('info')}模拟数据仅供联调，不作为检测报告</div>
  </aside>`;
}
function work(e){
  const done=final(e);
  return `<div class="line heading"><div class="line left"><h1>${esc(e.sample)}</h1>${phaseTag(e)}</div>
    <div class="actions">${done?exportsMenu():`<button class="stop" data-do="stop">终止实验</button>`}</div></div>
    ${seq.strip()}
    <div class="summary card">
    ${[['样品类型',types[e.type]],['当前进度',turn(e)],['稀释倍数',e.dilution+' 倍'],['每袋注入量',amount(e.dilution)],['嗅辨人数',e.count+' 人'],...(e.type==='source'?[['预稀释 K',e.k]]:[])].map(([l,v])=>`<div><small>${l}</small><strong>${v}</strong></div>`).join('')}
    </div>
    ${done?originals.card(e):''}
    <div class="grid work">
      <div class="card pad"><div class="line"><h2>${e.phase==='ready'?'配气单':done?'末次嗅辨记录':'实时嗅辨结果'}</h2>
      <span class="muted">${e.phase==='ready'?'可核对并调整注入袋号':'本次已交 '+total(e)+' / '+e.tasks.length}</span></div>
      ${taskTable(e)}</div>${progress(e)}
    </div>
    ${calculation(e)}
    ${detail(e)}`;
}
function calculation(e){
  const r=e.result??{};
  let content='';
  if(e.type==='source'){
    const groups=e.groups.slice();
    if(e.thresholds && e.groups.length<e.run) groups.push(e.thresholds);
    content=table(['实验',...inventory.slice(0,groups[0]?.length??4).map(i=>two(i)+' 号'), '均值','标准偏差'],groups.map((xs,i)=>['第 '+(i+1)+' 次',...xs.map(x=>fmt(x)),fmt(e.stats[i]?.mean),fmt(e.stats[i]?.sd,4)]));
    if(r.tests?.length) content+=table(['配对实验','t 值','双侧临界值','95% 检验'],r.tests.map(t=>[t.pair.join(' 与 '),fmt(t.t,3),fmt(t.critical,3),t.pass==null?'无法计算':t.pass?'无显著差异':'存在显著差异']));
    if(r.mean) content+=`<p class="formula">采用第 ${r.selected.join('、')} 次实验　X̄ = ${fmt(r.mean)}　K = ${e.k}　Y = 10<sup>${fmt(r.mean)}</sup> × ${e.k} = ${fmt(r.raw,4)}…　→　<b>${value(r)}</b></p>`;
    else content+='<p class="formula">按工位配对计算，个人嗅觉阈值 Xᵢ = (lg a₁ + lg a₂) / 2</p>';
  } else {
    content=e.levels.length?table(['稀释倍数','○ 正确','△ 不明确','× 错误','平均正解率 M','判定'],e.levels.map(l=>[l.dilution+' 倍',l.a,l.b,l.c,fmt(l.m),l.m>0.58?'继续稀释':'终止'])):'';
    content+=r.alpha!==undefined?`<p class="formula">M₁ = ${fmt(r.m1)}　M₂ = ${fmt(r.m2)}　α = ${fmt(r.alpha)}　β = ${r.beta}　Y = ${r.t1} × 10<sup>${fmt(r.alpha)} × ${r.beta}</sup> = ${fmt(r.raw,4)}…　→　<b>${value(r)}</b></p>`:
      '<p class="formula">M = (正确人次 + 0.33 × 不明确人次) / 18　　M ≤ 0.58 时终止</p>';
  }
  return `<section class="card pad summarycalc"><div class="line"><h2>${e.type==='source'?'个人阈值与 t 检验':'小组平均正解率'}</h2><span class="muted">HJ 1262—2022</span></div>${content}</section>`;
}
function allSteps(e) {
  return e.steps.at(-1)?.tasks[0].taskId===e.tasks[0].taskId?e.steps:[...e.steps,e];
}
const ops={create:'创建实验',key:'调整袋号',open:'开启嗅辨',vote:'确认提交',issue:'上报异常',replace:'补发气袋',stop:'终止实验',archive:'归档实验',recordInfo:'填写记录表头',confirm:'本人确认'};
function detail(e){
  const rows=allSteps(e).flatMap(s=>s.tasks.map(t=>[s.run,s.dilution,s.round,two(t.seat),t.blind,t.key,t.choice||'—',conf[t.confidence]||'—',mark(t),time(t.submittedAt)]));
  const table1=table(['实验','倍数','次序','工位','气袋组','注入袋','选择','自信度','判定','时间'],rows);
  const table2=table(['时间','操作人','操作','倍数','说明'],e.log.map(l=>[stamp(l.at),l.by,ops[l.action],l.dilution,esc(l.detail)||'—']));
  const issues=e.replaced.length?table(['原气袋组','异常','替换组','处置说明'],e.replaced.map(t=>[t.blind,esc(t.issue.reason),t.replacement,esc(t.detail)])):'';
  return `<details class="card pad" ${e.archivedAt?'open':''}><summary>嗅辨明细 <small>${rows.length} 条</small></summary>${table1}</details>
  <details class="card pad"><summary>操作日志 <small>${e.log.length} 条</small></summary>${issues}${table2}</details>`;
}
function exportsMenu(){return `<button class="btn" data-do="csv">${icon('down')}明细 CSV</button><button class="btn" data-do="json">完整记录</button>`;}
function recordView(e){
  return title(`<a class="textbtn" href="${archives.backLink()}" aria-label="返回记录">${icon('back')}</a> ${esc(e.sample)}`,
    `<div class="actions">${exportsMenu()}<button class="primary" data-archive-print="all">${icon('print')}打印 / PDF</button></div>`)+`<section class="card pad"><div class="line"><h2>${types[e.type]}　${phaseTag(e)}</h2><span class="muted">${e.method}</span></div><div class="big">${value(e.result)} <small>${e.result.value?'无量纲':''}</small></div><p>${esc(e.result.reason)}</p>
   ${e.sequenceId?`<p><a class="textbtn record-seq" href="#queue/${e.sequenceId}">${icon('layers')}${esc(e.sequenceName)}</a></p>`:''}<p class="muted">${stamp(e.createdAt)} 至 ${stamp(e.closedAt)}　·　${e.count} 人　·　初始 ${e.initial} 倍</p></section>`+originals.card(e)+calculation(e)+detail(e);
}
function exportData(kind){
  const e=page().startsWith('record/')?record:state.current;
  let data=JSON.stringify(e,null,2);
  if(kind==='csv'){
    const quote=v=>'"'+String(v).replace(/^[\s]*[=+\-@]/,"'$&").replaceAll('"','""')+'"';
    const rows=[['用途','序列名称','样品编号','样品类型','实验','倍数','次序','工位','气袋组','注入袋','选择','自信度','判定','提交时间','最终浓度'],
      ...allSteps(e).flatMap(s=>s.tasks.map(t=>['模拟测试',e.sequenceName??'',e.sample,types[e.type],s.run,s.dilution,s.round,t.seat,t.blind,t.key,t.choice||'',conf[t.confidence]||'',!t.choice?'':!t.correct?'错误':t.confidence==='guess'?'不明确':'正确',stamp(t.submittedAt),(e.result.qualifier??'')+(e.result.value??'')]))];
    data='\uFEFF'+rows.map(row=>row.map(quote).join(',')).join('\r\n');
  }
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([data],{type:kind==='csv'?'text/csv;charset=utf-8':'application/json'}));
  a.download='模拟-'+e.sample.replace(/[\\/:*?"<>|]/g,'_')+'.'+kind;
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
function checksView(list){
  return title('标准算例核验','<span class="muted">HJ 1262—2022　附录 E</span>')+
   list.map((e,i)=>`<section class="cases card pad"><div class="line"><h2>表 E.${i+1}　${i?'固定污染源废气':'环境空气及无组织排放'}</h2>
     <span class="tag ${e.result.value===e.expected?'finished':'paused'}">${e.result.value===e.expected?'核验通过':'数值不符'}</span></div>
     <div class="big">${value(e.result)} <small>无量纲　/　标准示例 ${e.expected}</small></div>
     ${calculation(e)}</section>`).join('')+'<p class="muted">算例使用附录 E 的数据独立计算，不写入实验记录。最终值按 HJ 905 第 7.1 条只舍不入。</p>';
}
async function render(){
  if(!state) return;
  const route=page(), id=++routeId;
  const section=route.startsWith('record/')?'history':route.split('/')[0];
  document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('selected',a.hash==='#'+section));
  try{
    if(section!=='history')archives.reset();
    if(section!=='roster')staff.reset();
    if(section==='queue') seq.render(main);
    else if(route==='roster') staff.render();
    else if(section==='history' && !route.startsWith('record/')) archives.render(route.split('/')[1]);
    else if(route.startsWith('record/')){
      record=null;
      main.innerHTML='<div class="empty">正在读取归档记录…</div>';
      const data=await request('records/'+route.slice(7));
      if(routeId!==id) return;
      if(!data.archivedAt || data.id!==route.slice(7))throw Error('未找到对应的归档记录');
      record=data;
      main.innerHTML=recordView(record);
    } else if(route==='checks'){
      sampleTests??=await request('examples');
      if(routeId!==id) return;
      main.innerHTML=checksView(sampleTests);
    } else if(route==='stations'){
      main.innerHTML=seatsView();updateControls();
    } else if(route==='home' && state.current) main.innerHTML=work(state.current);
    else location.replace('#queue');
    updateOnline();
  }catch(err){if(id===routeId)main.innerHTML=`<div class="empty">${esc(err.message)} <a href="#queue">回到样品序列</a></div>`;}
}
function confirmAction(action){
  const e=state.current, issue=e.tasks.find(t=>t.issue);
  const [title,msg,submit,reason]={
    stop:['终止本场实验','已有答案和终止原因将保留，终止后不能继续作答。','确认终止','终止原因'],
    replace:['更换气袋',issue?two(issue.seat)+' 号工位上报「'+issue.issue.reason+'」。请按原注入袋 '+issue.key+' 配制新组，确认后系统分配新组号并恢复作答。':'','确认补发','处置记录'],
    open:['确认配气并开始嗅辨',e.sample+'，'+e.dilution+' 倍，'+turn(e)+'。本次向 '+e.tasks.length+' 个工位发题，发题后锁定注入袋号。','开始嗅辨'],
    archive:originals.archive(e)
  }[action];
  modal.innerHTML=`<form><h2>${title}</h2><p>${esc(msg)}</p>${reason?`<label for="reason">${reason}</label><input required id="reason" maxlength="160" autocomplete="off">`:''}
    <div class="actions"><button type="button" class="btn" data-do="cancel">取消</button><button type="submit" class="primary ${action==='stop'?'danger':''}">${submit}</button></div></form>`;
  modal.querySelector('form').onsubmit=event=>{
    event.preventDefault();
    if(state.current?.revision!==e.revision || e.id!==state.current?.id){modal.close();notify('实验状态已更新，请重新确认');return;}
    send(action,{reason:$('#reason')?.value,seat:issue?.seat},e);
  };
  modal.showModal();
}
document.addEventListener('click',event=>{
  const btn=event.target.closest('button');
  if(!btn) return;
  const action=btn.dataset.do;
  if(action==='cancel') modal.close();
  else if(action==='recordInfo' && state.current) originals.edit(state.current);
  else if(btn.hasAttribute('data-archive-print')) archives.open(btn);
  else if(['csv','json'].includes(action)) exportData(action);
  else if(action && state.current) confirmAction(action);
});
main.addEventListener('change',({target:t})=>{
  if(t.dataset.key) send('key',{seat:Number(t.dataset.key),key:t.value}).then(render);
});
window.addEventListener('hashchange',()=>{modal.close();$('#queue-dialog').close();render();window.scrollTo(0,0);});
if(polling){
  // 上一请求完成后再计时。等待期间如果已收到操作结果，丢弃旧快照。
  async function poll(){
    if(loginExpired) return;
    const previous=state;
    try {
      const next=await request('state');
      if(loginExpired) return;
      if(previous===state)update(next);
      connected(true);
    } catch {
      if(previous===state)connected(false);
    }
    if(!loginExpired) setTimeout(poll,2000);
  }
  poll();
} else {
  const events=new EventSource('./api/events');
  events.onmessage=event=>{connected(true);update(JSON.parse(event.data));};
  events.onerror=()=>{connected(false);};
  setInterval(async()=>{
    if(!online) {try {update(await request('state'));}catch{}}
  },4000);
}
