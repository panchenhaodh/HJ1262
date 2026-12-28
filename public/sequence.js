import {parseSamples,template} from './import.mjs';

const $=selector=>document.querySelector(selector);
const dialog=$('#queue-dialog');
const localTime=date=>date?new Date(Date.parse(date)+8*3600000).toISOString().slice(0,19):'';
const archived=r=>r.phase!=='pending'&&r.phase!=='active';
function settings(item) {
  const source=item.type==='source';
  const multipliers=source?[10,30,100,300,1000,3000,10000,30000,100000]:[10,100,1000,10000,100000];
  const options=(values,now,unit)=>values.map(x=>`<option value="${x}" ${x===now?'selected':''}>${x} ${unit}</option>`).join('');
  return `<label>初始倍数<select name="initial">${options(multipliers,item.initial,'倍')}</select></label>
    <label>嗅辨人数<select name="count" ${source?'':'disabled'}>${options(source?[4,5,6]:[6],item.count,'人')}</select></label>
    ${source?`<label>预稀释 K<input name="k" type="number" value="${item.k??1}" min="1" max="1000000" step="any" required></label>`:''}`;
}
function numbered(sample,howMany){
  if(!Number.isInteger(howMany)||howMany<1||howMany>200) throw Error('每次可添加 1～200 个样品');
  if(howMany===1) return [sample];
  const match=/^(.*?)(\d+)$/.exec(sample);
  if(!match) throw Error('连续编号时，请用数字结尾，例如 HJ-001');
  const [,prefix,number]=match;
  return Array.from({length:howMany},(_,i)=>prefix+String(BigInt(number)+BigInt(i)).padStart(number.length,'0'));
}

export function sequenceUI({state,request,update,esc,types,icon,phase,notify,stamp,stationList}){
  let filter='all',term='',working=false;

  const routeId=()=>location.hash.split('/')[1]??'';
  const allRows=()=>state()?.queue??[];
  const groups=()=>state()?.sequences??[];
  const groupFor=id=>groups().find(s=>s.id===id);
  const rows=()=>allRows().filter(r=>r.sequenceId===routeId());
  const remaining=()=>rows().filter(r=>r.phase==='pending');
  const rowFor=id=>rows().find(r=>r.id===id);
  const btn=(op,name,id='',css='btn',extra='')=>`<button type="button" class="${css}" data-op="${op}" data-id="${id}" ${extra}>${name}</button>`;
  const nextButton=r=>btn('start',icon('flask')+'进入嗅辨 '+icon('arrow'),r.id,'primary');
  const groupLink=group=>'#queue/'+group.id;
  const isClosed=e=>['finished','stopped','review'].includes(e?.phase);
  const dateCode=()=>localTime(new Date().toISOString()).slice(0,10).replaceAll('-','');
  function suggest(){
    const prefix='HJ-'+dateCode()+'-';
    const taken=new Set([...allRows(),...state().history].map(r=>r.sample.toUpperCase()));
    let i=1;
    while(taken.has(prefix+String(i).padStart(3,'0'))) i++;
    return prefix+String(i).padStart(3,'0');
  }
  function badge(){
    const n=allRows().filter(r=>r.phase==='pending').length;
    $('#qbadge').textContent=n;$('#qbadge').hidden=!n;
    $('#qbadge').title='全部序列共 '+n+' 件待测';
  }
  function strip(){
    const e=state().current;
    if(!e) return '';
    const pending=allRows().filter(r=>r.sequenceId===e.sequenceId && r.phase==='pending'),next=pending[0];
    return `<div class="strip line"><div class="stripmeta">${icon('layers')}<a href="#queue/${e.sequenceId}">${esc(e.sequenceName)}　·　${pending.length} 件待测</a>
      ${e.point?'<span>当前点位 '+esc(e.point)+'</span>':''}${e.sampledAt?countdown(e):''}
      ${next?`<span>下一件　<b>${esc(next.sample)}</b>　${types[next.type]}</span>`:''}</div>
      <a class="textbtn" href="#queue/${e.sequenceId}">返回序列 ${icon('arrow')}</a></div>`;
  }
  function activeNotice(e){
    return `<div class="strip line"><div class="stripmeta">${icon('flask')}<b>${esc(e.sequenceName)}</b>
      <span>${esc(e.sample)}　·　${phase[e.phase]}${isClosed(e)?'，归档后可进入下一件':''}</span></div>
      <a class="btn" href="#home">${isClosed(e)?'查看并归档':'返回当前嗅辨'} ${icon('arrow')}</a></div>`;
  }
  function overview(main){
    const all=groups(), e=state().current;
    const make=btn('newSequence',icon('plus')+'创建样品序列','','primary');
    if(!all.length){
      main.innerHTML=`<div class="line heading"><h1>样品序列</h1><span class="date">${icon('calendar')}${localTime(new Date().toISOString()).slice(0,10)}</span></div>
      <div class="grid"><section class="card welcome">
        <div class="banner"><div class="subtitle"><i></i>HJ 1262—2022</div><h2>创建第一组样品序列</h2><p>三点比较式臭袋法</p></div>
        <div class="pad setup">
          <ol><li><b>创建样品序列</b><p>按检测日期或任务命名，分别管理每组样品。</p></li>
          <li><b>添加样品并排好顺序</b><p>可连续编号，也可从 Excel 粘贴或导入 CSV。</p></li>
          <li><b>从序列进入嗅辨</b><p>选择待测样品，核对配气单后再向工位发题。</p></li></ol>
          ${make}
        </div></section>${stationList()}</div>`;
      return;
    }
    const buckets=new Map(all.map(g=>[g.id,[]]));
    for(const row of allRows()) buckets.get(row.sequenceId)?.push(row);
    const records=new Map();
    for(const h of state().history) if(h.sequenceId) records.set(h.sequenceId,(records.get(h.sequenceId)??0)+1);
    const lines=[...all].reverse().map(g=>{
      const members=buckets.get(g.id), active=e?.sequenceId===g.id;
      const waiting=members.filter(r=>r.phase==='pending');
      const done=Math.max(members.filter(archived).length,records.get(g.id)??0);
      const total=done+waiting.length+Number(active);
      const status=active?(isClosed(e)?'待归档':phase[e.phase]):waiting.length?'待测':done?'已归档':'待添加样品';
      const next=active?e:waiting[0];
      return `<tr data-sequence="${g.id}"><td class="gname"><a href="${groupLink(g)}">${esc(g.name)}</a>
        <small>${stamp(g.createdAt)}</small></td><td><span class="tag ${active?'open':waiting.length?'ready':done?'finished':'pending'}">${status}</span></td>
        <td>${total} 件</td><td><b>${waiting.length}</b> 件</td><td>${done} 件</td>
        <td class="gname">${next?esc(next.sample):'—'}</td>
        <td><a class="textbtn" data-view href="${groupLink(g)}">${total?'进入序列':'添加样品'} ${icon('arrow')}</a></td></tr>`;
    });
    main.innerHTML=`<div class="line heading"><h1>样品序列</h1>${make}</div>${e?activeNotice(e):''}
      <section class="card pad seqbook"><div class="line"><h2>全部序列 <small>${all.length} 组</small></h2>
      <span class="muted">进入序列后，选择待测样品开始配气。</span></div>
      <div class="scroller"><table><thead><tr><th>序列名称 / 创建时间</th><th>状态</th><th>样品总数</th><th>待测</th><th>已归档</th><th>当前 / 下一件</th><th>操作</th></tr></thead>
      <tbody>${lines.join('')}</tbody></table></div></section>
      <div class="line equipment"><div class="line left">${icon('users')}<b>嗅辨工位</b><span class="muted"><strong data-count>0</strong> / 6 在线</span></div>
      <a class="textbtn" href="#stations" target="_blank" rel="noopener">六工位联调 ${icon('link')}</a></div>`;
  }
  function nameGroup(group){
    const prefix='序列-'+dateCode()+'-';
    let n=1;
    const name=()=>prefix+String(n).padStart(2,'0');
    while(groups().some(g=>g.name===name())) n++;
    const form=ask(group?'修改序列名称':'创建样品序列',`<p>${group?'首次进入嗅辨后，序列名称将锁定。':'创建后可在序列中添加样品、调整顺序，再进入嗅辨。'}</p>
      <label>序列名称<input name="sequenceName" required maxlength="64" autocomplete="off" value="${esc(group?.name??name())}"></label>`,
      group?'保存名称':'创建序列',()=>{
        const name=form.elements.sequenceName.value.trim();
        if(!name) throw Error('请填写序列名称');
        return group?{op:'renameSequence',sequenceId:group.id,name}:{op:'createSequence',name};
      });
    form.elements.sequenceName.select();
  }
  function countdown(r){
    if(!r.sampledAt) return '<span class="muted">未填采样时间</span>';
    const end=Date.parse(r.sampledAt)+86400000;
    const mins=Math.ceil((end-Date.now())/60000);
    const label=mins>1440?'采样时间在未来':mins<=0?'已达 24 h':('剩 '+Math.floor(mins/60)+' 小时 '+mins%60+' 分');
    return `<span class="${mins<=0||mins>1440?'bad':mins<=120?'guess':'muted'}" title="采样时间 ${localTime(r.sampledAt).replace('T',' ')}">${label}</span>`;
  }
  function visible(){
    const pending=remaining();
    const active=rows().filter(r=>r.phase==='active');
    const done=rows().filter(archived).reverse();
    return {all:[...active,...pending,...done],pending,active,done};
  }
  function rowMarkup(r,order,canStart) {
    const ready=r.phase==='pending';
    const current=r.phase==='active';
    const status=ready?'待测':current?phase[state().current.phase]+' · 当前':phase[r.phase];
    const pos=order.get(r.id);
    const reorder=ready?`<div class="qdir">
      ${btn('up','↑',r.id,'','title="上移" aria-label="上移" '+(pos===0?'disabled':''))}
      ${btn('down','↓',r.id,'','title="下移" aria-label="下移" '+(pos===order.size-1?'disabled':''))}</div>`:'';
    const edit=btn('edit','编辑',r.id,'textbtn');
    const actions=ready?
      `${canStart?btn('start','进入嗅辨',r.id,'textbtn'):''}${edit}${pos?btn('top','置顶',r.id,'textbtn'):''}${btn('remove','移除',r.id,'stop')}`:
      `<a class="textbtn" href="${current?'#home':'#record/'+r.experimentId}">${current?(isClosed(state().current)?'查看并归档':'返回嗅辨'):'查看记录'} ${icon('arrow')}</a>`;
    const concentration=state().history.find(h=>h.id===r.experimentId);
    return `<tr class="${current?'activeRow':''}"><td><div class="order">${ready?String(pos+1).padStart(2,'0'):current?icon('flask'):'—'}${reorder}</div></td>
      <td class="qsample"><b>${esc(r.sample)}</b>${r.point?'<small>'+esc(r.point)+'</small>':''}</td>
      <td>${types[r.type]}<small>${r.initial} 倍　·　${r.count} 人${r.k!==1?'　K = '+r.k:''}</small></td>
      <td>${archived(r)?(localTime(r.sampledAt).replace('T',' ')||'—'):countdown(r)}
      ${!archived(r)&&r.sampledAt?'<small>'+localTime(r.sampledAt).slice(0,16).replace('T',' ')+'</small>':''}</td>
      <td><span class="tag ${current?'open':r.phase}">${status}</span>${concentration?.value!=null?'<small>浓度 '+esc(concentration.qualifier)+concentration.value+'</small>':''}</td>
      <td><div class="actions">${actions}</div></td></tr>`;
  }
  function drawList(){
    const body=$('#qlist'); if(!body) return;
    const lists=visible(),query=term.toLowerCase().trim();
    const selected=lists[filter].filter(r=>(r.sample+' '+r.point).toLowerCase().includes(query));
    const order=new Map(lists.pending.map((r,i)=>[r.id,i]));
    const disabled=Boolean(state().current);
    if(!selected.length){
      body.innerHTML=rows().length?'<div class="empty">没有符合条件的样品</div>':
       `<div class="qempty"><div class="qpic">${icon('layers')}</div><h2>向序列添加样品</h2><p>填写首个编号及数量连续建样，或从 Excel 粘贴、导入 CSV。</p>
        <div class="actions">${btn('add',icon('plus')+'添加样品','','primary')}${btn('batch','批量导入')}</div></div>`;
      return;
    }
    body.innerHTML=`<div class="scroller"><table><thead><tr><th>待测顺序</th><th>样品编号 / 点位</th><th>类型与参数</th><th>采样与时限</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${selected.map(r=>rowMarkup(r,order,!disabled)).join('')}</tbody></table></div>`;
  }
  let previousGroup;
  function resetList(){
    term='';filter='all';
  }
  function render(main){
    const group=groupFor(routeId());
    if(previousGroup!==group?.id){
      previousGroup=group?.id;
      resetList();
    }
    if(!group){
      if(routeId()) history.replaceState(null,'','#queue');
      overview(main);return;
    }
    const lists=visible(),active=state().current,first=lists.pending[0];
    const e=active?.sequenceId===group.id?active:null;
    const prior=$('#qfind')===document.activeElement;
    const pos=$('#qfind')?.selectionStart;
    const tabs={all:'全部',pending:'待测',active:'当前实验',done:'已归档'};
    const editable=!e&&!lists.done.length&&!state().history.some(h=>h.sequenceId===group.id);
    const banner=active?activeNotice(active):first?`<div class="strip line"><div class="stripmeta">${icon('flask')}<b>下一件　${esc(first.sample)}</b>
        <span>${types[first.type]}　·　${first.initial} 倍起测　·　${first.count} 人</span></div>
        ${nextButton(first)}</div>`:'';
    main.innerHTML=`<div class="line bread"><a class="textbtn" href="#queue">${icon('back')} 全部样品序列</a>
      <div class="actions">${state().history.some(h=>h.sequenceId===group.id)?`<a class="textbtn" href="#history/${group.id}">${icon('archive')}查看本序列归档记录 ${icon('arrow')}</a>`:''}
        ${editable?btn('renameSequence','修改名称',group.id,'textbtn'):''}
        ${editable&&!lists.all.length?btn('removeSequence','移除空序列',group.id,'stop'):''}</div></div>
      <div class="line heading seqtitle"><h1>${esc(group.name)}</h1>${lists.all.length?`<div class="actions">
      ${btn('batch',icon('down')+'批量导入')}${btn('add',icon('plus')+'添加样品','','primary')}</div>`:''}</div>
      ${banner}
      <section class="card pad qcard"><div class="line qbar" ${lists.all.length?'':'hidden'}>
        <div class="qfilters">${Object.entries(tabs).map(([key,t])=>btn('filter',t+' '+lists[key].length,key,filter===key?'picked':'')).join('')}</div>
        <input type="search" id="qfind" aria-label="搜索编号或点位" placeholder="搜索编号或点位" value="${esc(term)}"></div>
        <div id="qlist"></div></section>
      <div class="line qfoot"><span>${active&&!e?'另一序列的实验尚未归档。您可以先安排本序列的样品。':'进入嗅辨后锁定当前样品参数，核对配气单后再发题。'}</span>
        ${lists.done.length?btn('clearDone','移出已归档样品','','textbtn'):''}</div>`;
    $('#qfind').oninput=event=>{term=event.target.value;drawList();};
    drawList();
    if(prior){$('#qfind').focus();$('#qfind').setSelectionRange(pos,pos);}
  }
  function error(message){
    if(dialog.open) $('#qerror').textContent=message; else notify(message);
  }
  async function change(body,revision=state().queueRevision){
    if(working) return;
    working=true;
    try {
      const next=await request('queue',{sequenceId:routeId()||undefined,...body,queueRevision:revision});
      if(dialog.open) dialog.close();
      if(['add','clearDone','edit','start'].includes(body.op)){term='';filter=['add','edit'].includes(body.op)?'pending':'all';}
      update(next);
      if(body.op==='createSequence') location.hash=groupLink(next.sequences.at(-1));
      else if(body.op==='removeSequence') location.hash='queue';
      else if(body.op==='start') location.hash='home';
      else if(body.op==='add') notify('已加入 '+body.items.length+' 件待测样品');
      if(['add','edit','clearDone'].includes(body.op)) render($('#main'));
    }catch(err){error(err.message);}finally{working=false;}
  }
  function ask(title,content,label,commit){
    dialog.innerHTML=`<form id="qform"><h2>${title}</h2>${content}<div id="qerror" role="alert"></div><div class="actions">${btn('cancel','取消')}<button type="submit" class="primary">${label}</button></div></form>`;
    const revision=state().queueRevision;
    $('#qform').onsubmit=event=>{
      event.preventDefault();
      try {change(commit(),revision);}catch(err){error(err.message);}
    };
    dialog.showModal();
    return $('#qform');
  }
  function edit(item,batch){
    const isEdit=Boolean(item);
    const r=item??{type:'ambient',sample:suggest(),point:'',sampledAt:'',initial:10,count:6,k:1};
    const defaults=`<label>${batch?'默认':''}样品类型<select name="type">${Object.entries(types).map(([k,v])=>`<option value="${k}" ${r.type===k?'selected':''}>${v}</option>`).join('')}</select></label>
      <div class="qcols" id="qparams">${settings(r)}</div>`;
    const fields=batch?
      `<p>从 Excel 复制多行，或选择 UTF-8 CSV。只贴编号时采用下面的默认参数，最多 200 件。</p>
      <div class="line"><button class="textbtn" data-op="template" type="button">${icon('down')}下载模板</button>
        <input id="csv" type="file" accept=".csv,.txt,.tsv" aria-label="导入 CSV"></div>
      <textarea required name="source" aria-label="粘贴样品" placeholder="HJ-001&#10;HJ-002&#10;HJ-003"></textarea>
      ${defaults}<div id="preview"></div>`:
      `<div class="qcols"><label>${isEdit?'样品编号':'首个样品编号'}<input required name="sample" maxlength="64" value="${esc(r.sample)}" autocomplete="off"></label>
      ${isEdit?'':'<label class="qty">连续数量<input required name="qty" type="number" value="1" min="1" max="200"></label>'}</div>
      <div id="preview"></div>
      <div class="qcols"><label>采样点位<input maxlength="120" name="point" value="${esc(r.point)}" placeholder="可选"></label>
      <label>采样时间（北京时间）<input type="datetime-local" step="1" name="sampledAt" value="${localTime(r.sampledAt)}"></label></div>${defaults}`;
    function collect(){
      const {type,initial,count,k,point,sampledAt,sample,source,qty}=form.elements;
      const base={type:type.value,initial:Number(initial.value),count:Number(count.value),k:Number(k?.value??1)};
      if(batch) return parseSamples(source.value,base);
      if(!sample.value.trim()) throw Error('请填写样品编号');
      return numbered(sample.value.trim(),Number(qty?.value??1)).map(name=>({...base,sample:name,
        point:point.value.trim(),sampledAt:sampledAt.value?new Date(sampledAt.value+'+08:00').toISOString():''}));
    }
    const form=ask(isEdit?'编辑待测样品':batch?'批量导入样品':'添加样品',fields,isEdit?'保存修改':'加入序列',()=>{
      const items=collect();
      return isEdit?{op:'edit',id:r.id,item:items[0]}:{op:'add',items};
    });
    function preview(){
      error('');
      $('#preview').textContent='';
      if(batch&&!form.elements.source.value.trim()) return;
      try{
        const items=collect();
        $('#preview').textContent=items.length===1&&!batch?'':('共 '+items.length+' 件　'+items[0].sample+(items.length>1?' → '+items.at(-1).sample:''));
      }catch(err){error(err.message);}
    }
    form.oninput=preview;
    form.elements.type.onchange=()=>{
      $('#qparams').innerHTML=settings({type:form.elements.type.value,initial:10,count:form.elements.type.value==='source'?4:6});
      preview();
    };
    if(batch) $('#csv').onchange=async event=>{
      const file=event.target.files[0]; if(!file)return;
      if(file.size>256*1024){error('请分批上传，文件最大 256 KB');return;}
      try{
        const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
        form.elements.source.value=text;preview();
      }catch{error('请使用 UTF-8 编码的 CSV 文件');}
    };
  }
  document.addEventListener('click',event=>{
    const button=event.target.closest('button[data-op]');
    if(!button || working) return;
    const {op,id}=button.dataset;
    if(op==='newSequence'){nameGroup();return;}
    if(op==='renameSequence'){nameGroup(groupFor(id));return;}
    if(op==='removeSequence'){
      ask('移除空序列','<p>确认移除「'+esc(groupFor(id).name)+'」？</p>','确认移除',()=>({op,sequenceId:id}));
      return;
    }
    const r=rowFor(id);
    if(op==='filter'){filter=id;render($('#main'));return;}
    if(op==='cancel'){dialog.close();return;}
    if(op==='add'||op==='edit'||op==='batch'){edit(r,op==='batch');return;}
    if(op==='template'){
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob(['\uFEFF'+template],{type:'text/csv;charset=utf-8'}));
      a.download='样品序列模板.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
      return;
    }
    if(['top','up','down'].includes(op)){
      const pos=remaining().indexOf(r);
      change({op:'move',id,to:op==='top'?0:pos+(op==='up'?-1:1)});
      return;
    }
    if(op==='start'){
      const age=r.sampledAt?Date.now()-Date.parse(r.sampledAt):null;
      if(age!==null && (age>=86400000||age<0)){
        ask('核对采样时间','<p>采样时间在未来或已满 24 小时，请核对。此操作仅允许模拟联调。</p>','继续模拟',()=>({op,id}));
      } else change({op,id});
      return;
    }
    if(op==='remove'||op==='clearDone'){
      const clear=op==='clearDone';
      ask(clear?'移出已归档样品':'移除待测样品',clear?'<p>仅从序列移出已归档样品，完整数据仍可在实验记录中查看。</p>':'<p>将「'+esc(r.sample)+'」从待测序列移除。</p>','确认移除',()=>({op,id}));
    }
  });
  setInterval(()=>{
    if($('#qlist'))drawList();
    if(location.hash==='#home' && $('.strip')) $('.strip').outerHTML=strip();
  },60000);
  return {render,strip,badge,resetList};
}
