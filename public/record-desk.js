export function recordDesk({esc,two,stamp,icon,modal,notify,request,update,endPoint,current}){
  function card(e){
    const people=window.recordPrint.participants(e);
    const signed=people.filter(p=>p.confirmation).length;
    const info=window.recordPrint.info(e);
    const source=e.type==='source';
    const editable=!e.archivedAt && (source||!signed);
    const code=source?'JL071':'JL072';
    const details=[info.project||'项目名称未填写','分析日期 '+info.date];
    if(source)details.push(info.temperature?info.temperature+' ℃':'温度未填写',info.humidity?info.humidity+' %':'湿度未填写');
    return `<section class="card pad originals">
      <div class="line"><div class="line left"><h2>原始记录</h2><span class="form-code">${code} · ${source?'固定污染源':'环境'}臭气浓度测定记录表</span></div>
        ${editable?'<button class="textbtn" data-do="recordInfo">'+(source?'核对日期与温湿度':'核对分析日期')+' '+icon('arrow')+'</button>':''}</div>
      <p class="paper-metadata">${details.map(esc).join('　·　')}</p>
      <div class="line"><div class="line left"><h3>JL074 · 嗅辨员个人嗅辨记录</h3>
        ${people.length?`<span class="confirmation-count">${signed} / ${people.length} 已确认</span>`:''}</div>
        ${e.archivedAt&&people.length?`<button class="btn" data-archive-print="personal">打印全部个人记录</button>`:''}</div>
      ${people.length?`<div class="person-cards">${people.map(p=>{
        const c=p.confirmation;
        const name=c?esc(c.name)+' · '+esc(c.code):e.archivedAt?'未确认':'待本人确认';
        return `<div class="person-slot">
          <div class="line"><b>${two(p.seat)} 号工位</b><span class="muted">${p.entries.length} 组</span></div>
          <span class="person-state ${c?'confirmed':''}">${name}</span>
          ${c||e.archivedAt?`<small>${c?stamp(c.at):'已归档'}</small>`:
            `<a class="seatlink open-personal" href="${endPoint(p.seat)}" target="_blank" rel="noopener" aria-label="打开 ${two(p.seat)} 号工位供本人核对">打开工位 ${icon('link')}</a>`}
          ${e.archivedAt?`<button class="textbtn" data-archive-print="personal" data-person="${p.seat}" aria-label="打印 ${two(p.seat)} 号个人记录">打印个人记录 ${icon('arrow')}</button>`:''}
        </div>`;
      }).join('')}</div>`:'<p>没有已提交的嗅辨答案，无需生成个人记录。</p>'}
      ${!e.archivedAt&&people.length>signed?`<p class="record-note">请嗅辨员在本人所在工位选择姓名，核对自动带出的代号与作答，勾选后点「确认本人记录」。缺少人员可前往<a class="textbtn" href="#roster">嗅辨员管理</a>添加。${signed?'分析日期已锁定。':'首人确认后分析日期锁定。'}归档后无法补签。</p>`:''}
    </section>`;
  }
  function archive(e){
    const pending=window.recordPrint.participants(e).filter(p=>!p.confirmation).map(p=>two(p.seat));
    return pending.length?
      [pending.length+' 份个人记录未确认','工位 '+pending.join('、')+' 尚未确认。归档后无法补签，个人记录将保留“未确认”状态。','仍然归档']:
      ['归档实验','归档后返回该样品所属序列。可在「实验记录」中查看并打印原始记录。','确认归档'];
  }
  function edit(e){
    const info=window.recordPrint.info(e);
    const locked=Object.keys(e.confirmations??{}).length>0;
    const optional=locked?' readonly':'';
    modal.innerHTML=`<form class="record-editor"><h2>核对原始记录表头</h2>
      <p>${locked?'已有嗅辨员确认，仅可补充温湿度。':'项目名称取自样品序列，分析日期默认为实验开始日。'}</p>
      <label>项目名称 / 受测单位<span class="record-project">${esc(info.project)||'未填写'}</span></label>
      <label>分析日期<input type="date" name="date" max="9999-12-31" min="0001-01-01" value="${esc(info.date)}"${optional}></label>
      ${e.type==='source'?`<div class="record-climate"><label>环境温度（℃）<input name="temperature" type="number" step="0.01" min="-50" max="80" value="${esc(info.temperature)}"></label>
        <label>相对湿度（%）<input name="humidity" type="number" step="0.01" min="0" max="100" value="${esc(info.humidity)}"></label></div>`:''}
      <p class="bad" role="alert" hidden></p>
      <div class="actions"><button type="button" class="btn" data-do="cancel">取消</button><button type="submit" class="primary">保存表头</button></div>
    </form>`;
    const form=modal.querySelector('form');
    const submit=form.querySelector('[type=submit]');
    form.onsubmit=async ev=>{
      ev.preventDefault();
      if(submit.disabled)return;
      const error=form.querySelector('[role=alert]');
      const data=Object.fromEntries(new FormData(form));
      const active=current();
      if(active?.id!==e.id||active.revision!==e.revision){
        error.textContent='记录已更新，请关闭后重新核对。';error.hidden=false;return;
      }
      submit.disabled=true;
      try{
        const result=await request('recordInfo',{id:e.id,revision:e.revision,temperature:'',humidity:'',...data});
        update(result);
        if(form.isConnected)modal.close();
        notify('原始记录表头已保存');
      }catch(err){
        error.textContent=err.message;error.hidden=false;submit.disabled=false;
      }
    };
    modal.showModal();
  }
  return {card,edit,archive};
}
