/* Coordinates are in original PDF points, measured downwards from the top left. */
(()=>{
  'use strict';
  const two=n=>String(n).padStart(2,'0');
  const dateInChina=iso=>new Intl.DateTimeFormat('sv-SE',{
    timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'
  }).format(new Date(iso));
  const timeInChina=iso=>new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false
  }).format(new Date(iso));
  const esc=s=>String(s??'').replace(/[<>&"']/g,ch=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[ch]));
  function info(e){
    const result={project:'',temperature:'',humidity:'',...e.recordInfo};
    result.date ||= e.createdAt?dateInChina(e.createdAt):'';
    if(e.sequenceName && !e.archivedAt && !Object.keys(e.confirmations??{}).length)result.project=e.sequenceName;
    return result;
  }
  function participants(e){
    const persons=Array.from({length:e.count},(_,index)=>({
      id:e.id,seat:index+1,phase:e.phase,sample:e.sample,...info(e),entries:[],
      confirmation:e.confirmations?.[index+1]??null
    }));
    const seen=new Set();
    for(const s of [...e.steps,e])for(const t of s.tasks){
      if(!t.choice||!t.submittedAt||seen.has(t.taskId)||!persons[t.seat-1])continue;
      seen.add(t.taskId);
      persons[t.seat-1].entries.push({blind:t.blind,choice:t.choice,confidence:t.confidence,submittedAt:t.submittedAt});
    }
    return persons.filter(p=>p.entries.length);
  }

  // JL074 has eight triplets of A/B/C, each with five answer columns.
  const top=[198.6,219.2,239.1,257.6,277.2,294.0,313.2,331.9,352.5,372.9,
    393.1,414.4,434.3,454.2,474.1,494.0,514.7,536.0,555.9,576.4,595.7,615.4,635.2,654.2,673.9];
  const cols=[158.3,237.6,317.0,396.4,476.5];
  const rowsPerPage=(top.length-1)/3;
  const phaseLabel=p=>p.phase==='review'?' · 待复核':p.phase==='stopped'?' · 已终止':'';
  const confirmedAt=c=>dateInChina(c.at)+' '+timeInChina(c.at);
  function personalPages(p){return groupPages([p]);}
  function groupPages(people){
    // The sample number spans A/B/C. Never fill spare columns with another sample.
    const rows=[];
    for(const person of people){
      for(let i=0;i<person.entries.length;i+=cols.length)
        rows.push({person,answers:person.entries.slice(i,i+cols.length)});
    }
    const count=Math.ceil(rows.length/rowsPerPage),pages=[];
    for(let idx=0;idx<count;idx++){
      const items=[];
      const add=(x,y,w,h,text,size=10)=>items.push({x,y,w,h,text,size});
      const rowData=rows.slice(idx*rowsPerPage,(idx+1)*rowsPerPage);
      const p=rowData[0].person;
      add(133,105,191,14,p.project,10);
      add(369,105,135,14,p.date,10);
      rowData.forEach(({person,answers},i)=>{
        const sample=Array.from(person.sample||'盲样');
        const r=3*i,y=top[r],height=top[r+3]-y;
        const width=Math.max(6,Math.ceil(sample.length/8));
        const parts=[];
        const serial=/^([^0-9]{1,5})?(20\d{6})([A-Za-z0-9-]{1,8})$/.exec(sample.join(''));
        if(serial)parts.push(...serial.slice(1).filter(Boolean));
        else for(let j=0;j<sample.length;j+=width)parts.push(sample.slice(j,j+width).join(''));
        const lines=parts.length;
        const h=Math.min(11,(height-3)/lines);
        for(let j=0;j<lines;j++)add(80,y+(height-h*lines)/2+j*h,37,h,
          parts[j],Math.min(9,h-0.3));
        answers.forEach((entry,col)=>{
          const pos='ABC'.indexOf(entry.choice);
          if(pos<0)throw Error('请核对嗅辨选择');
          const x=cols[col],y=top[r+pos],h=top[r+pos+1]-y;
          const sign=entry.confidence==='sure'?'+':entry.confidence==='guess'?'−':'';
          add(x+0.6,y+0.6,38,h*0.55,entry.choice+sign,9.2);
          add(x+0.6,y+h*0.55,38,h*0.42,'组 '+entry.blind,6.5);
        });
      });
      const signed=p.confirmation;
      const multipleCodes=new Set(rowData.map(row=>row.person.confirmation?.code)).size>1;
      add(151,702,85,16,signed?.name,11);
      add(313,702,85,16,multipleCodes?'见下方各行':signed?.code,11);
      add(420,702,20,16,idx+1,11);
      add(471,702,20,16,count,11);
      const legend=rowData.some(row=>row.answers.some(t=>t.confidence))?'　　+ 肯定　− 猜测':'';
      if(rowData.every(row=>row.person===p)){
        const note=signed?'本人已确认  '+confirmedAt(signed):'未确认';
        add(80,680,435,15,'工位 '+two(p.seat)+'　·　'+note+phaseLabel(p)+legend,8.5);
      }else{
        // Use the blank space below the signature line for each original confirmation.
        add(80,680,435,15,'本人已确认　·　各行工位及确认时间见下方'+legend,8.5);
        rowData.forEach(({person},i)=>{
          const c=person.confirmation;
          const code=multipleCodes?' · 代号 '+c.code:'';
          const note='第 '+(i+1)+' 行　工位 '+two(person.seat)+'　'+confirmedAt(c)+code+phaseLabel(person);
          items.push({x:80+220*(i%2),y:728+14*Math.floor(i/2),w:214,h:12,text:note,size:8.5,align:'left'});
        });
      }
      pages.push({form:'JL074',items});
    }
    return pages;
  }

  function nameKey(p){
    const c=p.confirmation;
    if(!c?.name?.trim()||!c.code?.trim()||!p.date||!Number.isFinite(Date.parse(c.at)))return null;
    return JSON.stringify([p.project,p.date,c.name.trim()]);
  }
  const codeKey=p=>p.confirmation.code.trim().normalize('NFKC').toUpperCase();

  function archivePlan(records,mode='all',seat=null){
    if(!Array.isArray(records)||!records.length)throw Error('请选择已归档的实验记录');
    if(!['all','result','personal'].includes(mode))throw Error('请选择有效的打印内容');
    if(seat!==null && (mode!=='personal'||records.length!==1||!Number.isSafeInteger(seat)||seat<1))
      throw Error('仅单场个人记录可指定工位，请核对工位号');
    // 先核对整批记录，不能跳过未归档或重复的实验后继续打印。
    const ids=new Set();
    for(const e of records){
      if(typeof e?.id!=='string'||!e.id.trim()||e.id.trim()!==e.id)throw Error('实验记录编号无效');
      if(ids.has(e.id))throw Error('实验记录重复，请重新选择');
      ids.add(e.id);
      if(typeof e.archivedAt!=='string'||!Number.isFinite(Date.parse(e.archivedAt))||
        !['finished','review','stopped'].includes(e.phase))throw Error('仅可打印已归档的实验记录');
    }
    const pages=[],details=[],sequences=new Map(),merged=[];
    let codeConflicts=0;
    for(const e of records){
      const results=mode==='personal'?[]:globalThis.resultPages(e);
      const people=mode==='result'?[]:participants(e).filter(p=>seat===null||seat===p.seat);
      const row={e,results,people,personal:[]};
      details.push(row);
      if(mode==='result')continue;
      // Old archives without a sequence ID and unsigned records stay independent.
      const id=typeof e.sequenceId==='string'&&e.sequenceId.trim()?e.sequenceId:null;
      if(!id){
        for(const p of people)row.personal.push(...personalPages(p));
        continue;
      }
      if(!sequences.has(id))sequences.set(id,[]);
      sequences.get(id).push(row);
    }
    for(const rows of sequences.values()){
      const groups=new Map(),names=new Map(),last=rows.at(-1);
      // The archive list is newest first. Keep the original list intact but fill
      // each person's form in the order the samples were actually analysed.
      const chronological=[...rows].sort((a,b)=>Date.parse(a.e.createdAt)-Date.parse(b.e.createdAt));
      for(const row of chronological)for(const p of row.people){
        const name=nameKey(p);
        let key=p;
        if(name){
          const code=codeKey(p);
          if(!names.has(name))names.set(name,new Set());
          names.get(name).add(code);
          key=JSON.stringify([name,code]);
        }
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push(p);
      }
      for(const codes of names.values())if(codes.size>1)codeConflicts++;
      for(const people of groups.values()){
        const sheets=groupPages(people);
        last.personal.push(...sheets);
        if(people.length>1)merged.push({people,count:sheets.length});
      }
    }
    for(const row of details)pages.push(...row.results,...row.personal);
    return {pages,details,merged,codeConflicts};
  }
  function archivePages(records,mode='all',seat=null){
    const {pages}=archivePlan(records,mode,seat);
    if(!pages.length)throw Error('所选范围没有可打印的个人嗅辨记录');
    return pages;
  }

  function direction(form){
    if(form==='JL074')return 'portrait';
    if(form==='JL071'||form==='JL072')return 'landscape';
    throw Error('原始记录表式无效');
  }
  function stationery(pages){
    if(!pages.length)throw Error('当前没有可打印的嗅辨记录');
    // 多方向时让每页声明纸张，单一方向沿用普通 @page 以兼容旧版浏览器。
    const directions=new Set(pages.map(p=>direction(p.form)));
    const paperRules=[...directions].map(side=>{
      const name=directions.size>1?'record-'+side:'';
      const [w,h]=side==='portrait'?[209.8,296.8]:[296.8,209.8];
      return '@page '+name+'{size:A4 '+side+';margin:0}'+
        '#record-paper .original-sheet.'+side+'{'+(name?'page:'+name+';':'')+
        'width:'+w+'mm;height:'+h+'mm}';
    }).join('');
    // Use a foreground image. Printing is independent of “print background graphics”.
    const css=paperRules+
      '@media screen {#record-paper{position:fixed;top:0;left:-200vw;visibility:hidden;pointer-events:none}}'+
      '@media print {html:root,body {display:block!important;width:auto!important;min-width:0!important;'+
      'max-width:none!important;height:auto!important;min-height:0!important;overflow:visible!important;'+
      'padding:0!important;margin:0!important;background:white!important}'+
      'body>:not(#record-paper){display:none!important}#record-paper{display:block!important;position:static!important;margin:0!important;padding:0!important}}'+
      '#record-paper .original-sheet{display:block;position:relative;break-inside:avoid;overflow:hidden;margin:0;padding:0;border:0;background:white}'+
      '#record-paper .original-sheet+.original-sheet{break-before:page}'+
      '#record-paper .original-sheet>img,#record-paper .original-sheet>svg{position:absolute;display:block;inset:0;'+
      'width:100%;height:100%;max-width:none;max-height:none;fill:black;stroke:none;overflow:hidden;'+
      'font-family:"Times New Roman","SimSun","Songti SC","Noto Serif CJK SC",serif;line-height:1;font-weight:400;letter-spacing:0}';
    const sheets=pages.map(({form,items})=>{
      const side=direction(form);
      const [w,h]=side==='portrait'?[595.3,841.9]:[841.9,595.3];
      let svg='';
      for(const {x,y,w:width,h:height,size=9,text,align,white} of items){
        if(![x,y,width,height,size].every(Number.isFinite))throw Error('原始记录的打印位置无效');
        if(white){svg+='<rect fill="white" x="'+x+'" y="'+y+'" width="'+width+'" height="'+height+'"/>';continue;}
        if(text==null||text==='')continue;
        const start=align==='left'||align==='start',end=align==='right'||align==='end';
        const left=start?x:end?x+width:x+width/2;
        const font=Math.min(size,height*0.95);
        svg+='<text xml:space="preserve" x="'+left+'" y="'+(y+height/2+font*0.34)+'" data-fit="'+width+'" font-size="'+font+
          '" text-anchor="'+(start?'start':end?'end':'middle')+'">'+esc(text)+'</text>';
      }
      return '<div class="original-sheet '+side+'"><img alt="" src="./'+form+'.svg">'+
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+w+' '+h+'">'+svg+'</svg></div>';
    }).join('');
    return {css,sheets};
  }
  function fit(paper){
    for(const el of paper.querySelectorAll('text[data-fit]')){
      const length=el.getComputedTextLength(),limit=Number(el.dataset.fit)-0.5;
      if(length>limit && limit>0){
        el.setAttribute('textLength',limit);
        el.setAttribute('lengthAdjust','spacingAndGlyphs');
      }
    }
  }
  let active=null;
  async function print(pages,filename,isCurrent=()=>true){
    // A second click during preparation must never queue another print dialog.
    if(active){
      if(!active.returned || active.media?.matches)return;
      active.cleanup();
    }
    if(typeof window.print!=='function')throw Error('当前浏览器不支持打印，请在系统浏览器中打开。');
    const {css,sheets}=stationery(pages);
    const paper=document.createElement('div'),style=document.createElement('style');
    const oldTitle=document.title;
    const media=window.matchMedia?.('print');
    const job={cleanup,media,returned:false};
    let timer,timeout=false;
    function mediaChanged(event){if(!event.matches)cleanup();}
    function cleanup(){
      if(active!==job)return;
      active=null;
      clearTimeout(timer);
      window.removeEventListener('afterprint',cleanup);
      window.removeEventListener('focus',cleanup);
      media?.removeEventListener?.('change',mediaChanged);
      paper.remove();
      style.remove();
      document.title=oldTitle;
    }
    active=job;
    try{
      paper.id='record-paper';
      paper.setAttribute('aria-hidden','true');
      paper.innerHTML=sheets;
      style.textContent=css;
      document.head.append(style);
      document.body.append(paper);
      const ready=Promise.all([document.fonts?.ready,...Array.from(paper.querySelectorAll('img'),img=>img.decode())]);
      await Promise.race([ready,new Promise((_,reject)=>{
        timer=setTimeout(()=>{timeout=true;reject(Error('加载超时'));},8000);
      })]);
      clearTimeout(timer);
    }catch(err){
      cleanup();
      throw Error(timeout?'原始记录表加载超时，请检查网络后重新点击打印。':'原始记录表加载失败，请重新点击打印。',{cause:err});
    }
    if(!isCurrent()){
      cleanup();
      throw Error('记录已更新，请核对后重新打印。');
    }
    try{
      fit(paper);
      document.title=filename.replace(/[\\/:*?"<>|]/g,'_');
      window.addEventListener('afterprint',cleanup,{once:true});
      media?.addEventListener?.('change',mediaChanged);
      window.print();
      // Some browsers return before closing preview, or omit afterprint on cancel.
      if(active===job){
        job.returned=true;
        window.addEventListener('focus',cleanup,{once:true});
        timer=setTimeout(cleanup,media?.matches?60000:1000);
      }
    }catch(err){
      cleanup();
      throw Error('无法打开打印预览，请在系统浏览器中重试。',{cause:err});
    }
  }
  async function archive(records,mode='all',seat=null,isCurrent=()=>true){
    const pages=archivePages(records,mode,seat);
    const label=mode==='personal'?'JL074-'+(seat===null?'全部工位':'工位'+two(seat)):
      mode==='result'?(records.length===1?pages[0].form:'测定记录'):'原始记录';
    const target=records.length===1?records[0].sample:records.length+'场实验';
    return print(pages,label+'-'+target,isCurrent);
  }
  globalThis.recordPrint={info,participants,personalPages,stationery,fit,archivePlan,archivePages,archive};
})();
