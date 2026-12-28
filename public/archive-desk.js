// The list contains summaries only. Fetch full originals just for the selected archives.
export function archiveSelection(){
  const ids=new Set();
  let term='',sequence='';
  function filter(rows){
    const needle=term.trim().toLowerCase();
    return rows.filter(r=>(!sequence || r.sequenceId===sequence) &&
      (r.sample+' '+(r.sequenceName??'')).toLowerCase().includes(needle));
  }
  function chosen(rows){return rows.filter(r=>ids.has(r.id));}
  return {filter,chosen,
    get term(){return term;},get sequence(){return sequence;},
    search(text){term=text;},group(id){sequence=id||'';},
    has(id){return ids.has(id);},
    set(id,checked){if(checked)ids.add(id);else ids.delete(id);},
    clear(){ids.clear();},
    reset(){term=sequence='';ids.clear();}
  };
}

export async function loadArchives(rows,request,current,onProgress){
  if(!rows.length)throw Error('请先勾选已归档的实验');
  const records=[];
  // Leave room for polling. A failed request cancels the entire print job.
  for(let i=0;i<rows.length;i+=3){
    if(!current())return null;
    const next=await Promise.all(rows.slice(i,i+3).map(async row=>{
      try{
        const record=await request('records/'+row.id);
        if(!record.archivedAt||record.id!==row.id||record.sample!==row.sample)throw Error();
        return record;
      }catch{
        throw Error(`无法读取「${row.sample}」的归档记录，已取消整批打印。请重试。`);
      }
    }));
    if(!current())return null;
    records.push(...next);
    onProgress(records.length);
  }
  return records;
}

export function archiveDesk({main,modal,request,notify,title,table,icon,esc,types,stamp,phaseTag,value,historyRows,currentRecord}){
  const selection=archiveSelection();
  const backLink=()=>selection.sequence?'#history/'+selection.sequence:'#history';
  const find=selector=>main.querySelector(selector);
  let preparing=false;
  function sync(){
    const visible=selection.filter(historyRows());
    const count=selection.chosen(historyRows()).length,shown=selection.chosen(visible).length;
    const all=find('#archive-all');
    if(all){
      all.checked=!!visible.length && shown===visible.length;
      all.indeterminate=shown>0 && shown<visible.length;
    }
    find('#archive-count').textContent=`已选 ${count} 场`+(count>shown?`，其中 ${count-shown} 场不在当前筛选范围`:'');
    find('#archive-clear').hidden=!count;
    find('#archive-print').disabled=!count||preparing;
  }
  function draw(){
    const rows=selection.filter(historyRows());
    const all='<input type="checkbox" id="archive-all" aria-label="全选当前筛选结果" title="全选当前筛选结果">';
    const message=historyRows().length?'没有符合条件的归档记录':'暂无归档记录，在「当前嗅辨」归档实验后即可在此打印';
    find('#records').innerHTML=rows.length?
      table([all,'样品编号','所属序列','样品类型','结束时间','状态','臭气浓度','操作'],rows.map(r=>[
        `<input type="checkbox" data-pick="${esc(r.id)}" aria-label="选择 ${esc(r.sample)}" ${selection.has(r.id)?'checked':''}>`,
        `<b>${esc(r.sample)}</b>`,
        r.sequenceId?`<a class="textbtn" href="#queue/${esc(r.sequenceId)}">${esc(r.sequenceName)}</a>`:'—',
        types[r.type],stamp(r.closedAt),phaseTag(r),value(r),
        `<a class="textbtn" href="#record/${esc(r.id)}">查看 ${icon('arrow')}</a>`
      ])):`<div class="empty">${icon('archive')}${message}</div>`;
    sync();
  }
  function render(group){
    const rows=historyRows();
    const groups=new Map(rows.filter(r=>r.sequenceId).map(r=>[r.sequenceId,r.sequenceName]));
    if(group && !groups.has(group)){history.replaceState(null,'','#history');group='';}
    selection.group(group);
    main.innerHTML=title('实验记录',`<span class="muted">已归档 ${rows.length} 场</span>`)+
      `<section class="card pad archive-list">
        <div class="line">
          <div class="actions archive-search">
            <select id="archive-group" aria-label="按样品序列筛选"><option value="">全部样品序列</option>${
              [...groups].map(([id,name])=>`<option value="${esc(id)}" ${selection.sequence===id?'selected':''}>${esc(name)}</option>`).join('')}</select>
            <input id="search" type="search" placeholder="搜索样品编号或序列名称" aria-label="搜索样品编号或序列名称" value="${esc(selection.term)}">
          </div>
          <div class="actions archive-batch"><span id="archive-count" aria-live="polite"></span>
            <button class="textbtn" id="archive-clear" hidden>清空选择</button>
            <button class="primary" data-archive-print="batch" id="archive-print" disabled>${icon('print')}批量打印 / PDF</button>
          </div>
        </div><div id="records"></div>
      </section>`;
    find('#search').oninput=ev=>{selection.search(ev.target.value);draw();};
    find('#archive-group').onchange=ev=>{
      selection.group(ev.target.value);
      history.replaceState(null,'',backLink());
      draw();
    };
    find('#archive-clear').onclick=()=>{selection.clear();draw();};
    find('#records').onchange=({target:t})=>{
      if(t.id==='archive-all'){
        for(const box of main.querySelectorAll('[data-pick]')){
          box.checked=t.checked;
          selection.set(box.dataset.pick,t.checked);
        }
      }else if(t.dataset.pick)selection.set(t.dataset.pick,t.checked);
      sync();
    };
    draw();
  }

  async function open(button){
    if(preparing||modal.open)return;
    const route=location.hash,kind=button.dataset.archivePrint;
    const multiple=kind==='batch',seat=button.dataset.person?Number(button.dataset.person):null;
    const current=currentRecord();
    if(multiple?!/^#history(?:\/|$)/.test(route):!current?.archivedAt||route!=='#record/'+current.id)
      return notify('请在实验记录中选择已归档的实验');
    const rows=multiple?selection.chosen(historyRows()):[current];
    if(!rows.length)return notify('请先勾选已归档的实验');
    modal.innerHTML=`<form class="archive-options"><h2>打印归档记录</h2>
      <p role="status">正在读取 0 / ${rows.length} 场…</p>
      <div class="actions"><button type="button" class="btn" data-do="cancel">取消</button></div></form>`;
    const form=modal.querySelector('form'),status=form.querySelector('[role=status]');
    const stillOpen=()=>modal.open && form.isConnected && route===location.hash;
    modal.showModal();
    try{
      const records=multiple?await loadArchives(rows,request,stillOpen,n=>status.textContent=`正在读取 ${n} / ${rows.length} 场…`):[current];
      if(!records||!stillOpen())return;
      const printer=window.recordPrint;
      const modes=kind==='personal'?[['personal',seat?'工位 '+String(seat).padStart(2,'0')+' 个人记录':'全部个人记录']]:
        [['all','测定表和个人表'],['result','仅测定表'],['personal','仅个人表']];
      const {details,merged,codeConflicts}=printer.archivePlan(records,modes[0][0],seat);
      const resultPages=details.reduce((n,row)=>n+row.results.length,0);
      const personalPages=details.reduce((n,row)=>n+row.personal.length,0);
      const originals=details.reduce((n,row)=>n+row.people.length,0);
      form.innerHTML=`<h2>打印归档记录</h2><div class="archive-modes">${modes.map(([id,label],i)=>
        `<label><input type="radio" name="mode" value="${id}" ${i===0?'checked':''}>${label}</label>`).join('')}</div>
        <p class="archive-summary" role="status"></p>
        <div class="print-merge" hidden>
          <small>同序列、同项目、同分析日期，且本人确认的姓名和固定个人代号均一致时，JL074 自动合并。</small>
          ${codeConflicts?`<div class="print-notice">${codeConflicts} 组同名记录使用了不同的个人代号，已按代号分开打印。</div>`:''}
          <details hidden><summary></summary><ul class="print-list"></ul></details>
        </div>
        <ol class="print-list"></ol><p class="print-notice"></p>
        <div class="actions"><button type="button" class="btn" data-do="cancel">取消</button>
        <button type="submit" class="primary">${icon('print')}打印 / PDF</button></div>`;
      const mode=()=>form.querySelector('[name=mode]:checked').value;
      const submit=form.querySelector('[type=submit]');
      if(merged.length){
        const breakdown=form.querySelector('details');
        breakdown.hidden=false;
        breakdown.querySelector('summary').textContent=`查看合并明细（${merged.length} 组）`;
        breakdown.querySelector('ul').innerHTML=merged.map(({people,count})=>{
          const p=people[0],codes=Array.from(new Set(people.map(v=>v.confirmation.code)));
          return `<li><div><b>${esc(p.confirmation.name)} · ${esc(codes.join('、'))}</b>
            <small>${esc(p.project||'项目名称未填写')} · ${esc(p.date)}</small>
            <small>${people.map(person=>esc(person.sample)+(codes.length>1?'（'+esc(person.confirmation.code)+'）':'')).join('、')}</small></div>
            <span>${people.length} 份 → ${count} 页</span></li>`;
        }).join('');
      }
      function preview(){
        const results=mode()!=='personal',personal=mode()!=='result';
        const pages=(results?resultPages:0)+(personal?personalPages:0);
        let missing=0,unsigned=0;
        form.querySelector('ol').innerHTML=details.map(row=>{
          const labels=[];
          if(results)labels.push(`测定表 ${row.results.length} 页`);
          if(personal){
            if(!row.people.length)missing++;
            unsigned+=row.people.filter(p=>!p.confirmation).length;
            labels.push(row.people.length?`个人记录 ${row.people.length} 份`:'无个人记录');
          }
          return `<li><div><b>${esc(row.e.sample)}</b><small>${esc(row.e.sequenceName||'未关联序列')}</small></div>
            <span>${labels.join('<br>')}</span></li>`;
        }).join('');
        form.querySelector('[role=status]').textContent=`已选 ${records.length} 场 · 共 ${pages} 页`+
          (results?` · 测定表 ${resultPages} 页`:'')+
          (personal?` · 个人记录 ${originals} 份${merged.length?'合并后':'共'} ${personalPages} 页`:'');
        form.querySelector('.print-merge').hidden=!personal||records.length<2;
        const note=form.querySelector('p.print-notice');
        note.textContent=(missing?`${missing} 场没有已提交的嗅辨答案，不生成个人表。`:'')+
          (unsigned?`${unsigned} 份个人记录未确认，将单独打印并标注“未确认”。`:'');
        note.hidden=!note.textContent;
        submit.disabled=!pages;
      }
      form.onchange=preview;
      preview();
      form.onsubmit=async event=>{
        event.preventDefault();
        if(!stillOpen()||preparing||submit.disabled)return;
        const choice=mode();
        preparing=true;
        const buttons=main.querySelectorAll('[data-archive-print]:enabled');
        const label=[...button.childNodes];
        try{
          buttons.forEach(b=>b.disabled=true);
          button.setAttribute('aria-busy','true');
          button.textContent='正在加载表格…';
          modal.close();
          await printer.archive(records,choice,seat,()=>route===location.hash && form.isConnected);
        }catch(err){notify(err.message||'打印失败，请重试');}
        finally{
          preparing=false;
          button.replaceChildren(...label);
          button.removeAttribute('aria-busy');
          buttons.forEach(b=>b.disabled=false);
          if(find('#archive-print'))sync();
        }
      };
    }catch(err){
      if(stillOpen()){modal.close();notify(err.message||'读取归档失败，请重试');}
    }
  }
  return {render,open,backLink,reset:()=>selection.reset()};
}
