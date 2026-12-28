const key=value=>value.normalize('NFKC').toUpperCase();

// 支持从表格复制两列。使用制表符或逗号时保留姓名内的空格。
function parseRows(text){
  const rows=[];
  const lines=text.split(/\r\n?|\n/);
  for(const [index,line] of lines.entries()){
    if(!line.trim())continue;
    const cells=(line.includes('\t')?line.split('\t'): /[,，]/.test(line)?line.split(/[,，]/):line.trim().split(/\s+/)).map(s=>s.trim());
    if(!rows.length && cells.length===2 && ['姓名','嗅辨员姓名'].includes(cells[0]) &&
       ['代号','个人代号','嗅辨员代号'].includes(cells[1]))continue;
    if(cells.length!==2)throw Error(`第 ${index+1} 行应为姓名和个人代号两列`);
    rows.push({name:cells[0],code:cells[1],line:index+1});
    if(rows.length>500)throw Error('一次最多添加 500 人，请分批添加');
  }
  if(!rows.length)throw Error('请粘贴姓名和个人代号');
  return rows;
}

function validate(rows,members,editingId){
  const taken=new Map(members.filter(m=>m.id!==editingId).map(m=>[key(m.code),m]));
  const seen=new Map();
  return rows.map(({name,code,line})=>{
    const prefix=line?`第 ${line} 行，`:'';
    if(!name||name.length>20)throw Error(prefix+'姓名应为 1～20 个字符');
    if(!code||code.length>12)throw Error(prefix+'个人代号应为 1～12 个字符');
    const id=key(code),existing=taken.get(id);
    if(existing)throw Error(prefix+`代号「${code}」已由${existing.name}使用${existing.active?'':'（已停用）'}，请核对名单`);
    if(seen.has(id))throw Error(prefix+`代号「${code}」与第 ${seen.get(id)} 行重复`);
    seen.set(id,line);
    return {name,code};
  });
}

export function rosterDesk({main,modal,request,notify,update,title,icon,esc,roster}){
  let term='',filter='all',revisionShown;
  const find=selector=>main.querySelector(selector);
  const filters={all:'全部',active:'已启用',inactive:'已停用'};
  const controls=`<div class="actions">
    <button type="button" class="btn" data-roster="batch">${icon('users')}批量添加</button>
    <button type="button" class="primary" data-roster="add">${icon('plus')}新增嗅辨员</button>
  </div>`;

  function reset(){
    term='';
    filter='all';
    revisionShown=undefined;
  }
  function row(m){
    const status=m.active?'停用':'重新启用';
    const button=(action,label)=>`<button type="button" class="textbtn" data-roster="${action}" data-id="${esc(m.id)}"
      aria-label="${label} ${esc(m.name)}（${esc(m.code)}）">${label}</button>`;
    return `<tr><td><b>${esc(m.name)}</b></td><td><span class="roster-code">${esc(m.code)}</span></td>
      <td><span class="tag ${m.active?'open':'stopped'}">${m.active?'已启用':'已停用'}</span></td>
      <td><div class="actions">${button('edit','编辑')}${button('status',status)}</div></td></tr>`;
  }
  function draw(){
    const {members,revision}=roster();
    const active=members.filter(m=>m.active).length;
    const counts={all:members.length,active,inactive:members.length-active};
    const needle=key(term.trim());
    const rows=members.filter(m=>(filter==='all'||m.active===(filter==='active')) &&
      (key(m.name).includes(needle)||key(m.code).includes(needle)));
    const heading=find('.roster-desk .heading');
    const actions=heading.querySelector('.actions');
    if(!members.length)actions?.remove();
    else if(!actions)heading.insertAdjacentHTML('beforeend',controls);
    find('.roster-bar').hidden=!members.length;
    for(const [id,label] of Object.entries(filters)){
      const tab=find(`[data-roster-filter="${id}"]`);
      tab.setAttribute('aria-pressed',String(id===filter));
      tab.textContent=label+' '+counts[id];
    }
    const list=find('#roster-list');
    if(!members.length){
      list.innerHTML=`<div class="roster-empty"><div class="tile">${icon('users')}</div>
        <h2>还没有嗅辨员</h2><p>逐个填写姓名和个人代号，或从表格中复制两列批量添加。</p>${controls}</div>`;
    }else if(!rows.length){
      list.innerHTML=`<div class="roster-empty"><p>没有符合条件的嗅辨员</p>
        <button type="button" class="textbtn" data-roster="clear">清除筛选</button></div>`;
    }else{
      list.innerHTML=`<div class="scroller"><table aria-label="嗅辨员名单">
        <thead><tr><th>姓名</th><th>个人代号</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>${rows.map(row).join('')}</tbody></table></div>`;
    }
    revisionShown=revision;
  }
  function render(){
    // 轮询只刷新名单，避免中断中文输入或关闭尚未提交的弹窗。
    if(find('.roster-desk')){
      if(revisionShown!==roster().revision)draw();
      return;
    }
    main.innerHTML=`<div class="roster-desk">${title('嗅辨员管理')}
      <section class="card pad"><div class="line roster-bar">
        <div role="group" aria-label="按启用状态筛选" class="roster-filters">${Object.keys(filters).map(id=>
          `<button type="button" data-roster-filter="${id}"></button>`).join('')}</div>
        <input id="roster-find" type="search" placeholder="搜索姓名或代号" aria-label="搜索姓名或代号" value="${esc(term)}">
      </div><div id="roster-list"></div></section>
      <p class="hint">${icon('info')}同名人员按个人代号区分。换工位后仍使用本人的固定代号。修改或停用人员不会更改已确认的记录。</p>
    </div>`;
    find('#roster-find').oninput=event=>{term=event.target.value;draw();};
    find('.roster-desk').onclick=event=>{
      const btn=event.target.closest('button');
      if(!btn||modal.open)return;
      const {roster:action,rosterFilter,id}=btn.dataset;
      if(rosterFilter){filter=rosterFilter;draw();return;}
      if(action==='clear'){
        reset();
        find('#roster-find').value='';
        draw();
        find('#roster-find').focus();
        return;
      }
      if(action==='add'||action==='batch'){edit(action);return;}
      const member=roster().members.find(m=>String(m.id)===id);
      if(member)edit(action,member);
    };
    draw();
  }

  function edit(action,member){
    const batch=action==='batch',status=action==='status',active=!member?.active;
    const heading=status?(active?'重新启用':'停用')+'嗅辨员':
      batch?'批量添加嗅辨员':member?'编辑嗅辨员':'新增嗅辨员';
    let revision=roster().revision;
    const label=status?(active?'确认启用':'确认停用'):member?'保存修改':'确认添加';
    const fields=status?`<p>确认${active?'重新启用':'停用'} <b>${esc(member.name)}（${esc(member.code)}）</b>？</p>
      <p>${active?'启用后可继续使用原个人代号。':'停用后保留名单和代号，可随时重新启用。'}已确认的记录不受影响。</p>`:
      batch?`<p>每行一人，依次填写姓名和个人代号，用空格、逗号或制表符分隔。可从表格直接粘贴，一次最多 500 人。</p>
        <label>姓名和个人代号<textarea required name="rows" rows="6" autofocus spellcheck="false" placeholder="张三　XB01&#10;李四　XB02"></textarea></label>
        <div class="roster-preview" role="status"></div>`:
      `<p>姓名可以重复，个人代号须唯一。${member?'修改不会更改已确认的记录。':'换工位后继续使用同一代号。'}</p>
        <label>姓名<input required name="name" maxlength="20" autofocus value="${esc(member?.name)}" placeholder="填写本人姓名"></label>
        <label>个人代号<input required name="code" maxlength="12" spellcheck="false" value="${esc(member?.code)}" placeholder="例如 XB01"></label>`;
    modal.innerHTML=`<form class="roster-form" autocomplete="off" aria-labelledby="roster-heading">
      <h2 id="roster-heading">${heading}</h2>${fields}
      <p role="alert" class="bad" hidden></p>
      <div class="actions"><button class="btn" type="button" data-do="cancel">取消</button>
        <button class="primary${status&&!active?' danger':''}" type="submit">${label}</button></div></form>`;
    const form=modal.querySelector('form'),submit=form.querySelector('[type=submit]');
    const error=form.querySelector('[role=alert]'),preview=form.querySelector('.roster-preview');
    const visible=()=>modal.open && form.isConnected;
    const message=text=>{error.textContent=text;error.hidden=!text;};
    function entries(){
      const value=field=>form.elements.namedItem(field).value.trim();
      const rows=batch?parseRows(form.elements.namedItem('rows').value):[{name:value('name'),code:value('code')}];
      return validate(rows,roster().members,member?.id);
    }
    form.oninput=()=>{
      message('');
      if(!batch)return;
      try{
        const members=entries();
        preview.textContent=`可添加 ${members.length} 人`;
      }catch(err){
        preview.textContent='';
        message(err.message);
      }
    };
    function stale(){
      const latest=roster();
      if(revision===latest.revision)return false;
      revision=latest.revision;
      const current=member&&latest.members.find(m=>m.id===member.id);
      const detail=current?`当前为 ${current.name}（${current.code}），${current.active?'已启用':'已停用'}。`:'';
      if(current && status && current.active===active){
        modal.close();
        notify(detail);
      }else{
        message('名单已更新。'+detail+'请核对后再次提交。');
      }
      return true;
    }
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled||stale())return;
      message('');
      let body;
      try{
        if(status)body={op:'status',id:member.id,active};
        else if(member)body={op:'edit',id:member.id,...entries()[0]};
        else body={op:'add',members:entries()};
      }catch(err){message(err.message);return;}
      const controls=form.querySelectorAll('input,textarea,button');
      controls.forEach(el=>el.disabled=true);
      submit.textContent='正在保存…';
      try{
        const next=await request('roster',{...body,revision});
        update(next);
        if(visible())modal.close();
        notify(status?(active?'已重新启用嗅辨员':'已停用嗅辨员'):member?'已保存修改':`已添加 ${body.members.length} 名嗅辨员`);
      }catch(err){
        if(!visible()||stale())return;
        message(err.message==='Failed to fetch'||err.name==='TimeoutError'?
          '未收到保存结果，请核对名单后重试。':err.message||'保存失败，请重试');
      }finally{
        controls.forEach(el=>el.disabled=false);
        submit.textContent=label;
      }
    };
    modal.showModal();
  }
  return {render,reset};
}
