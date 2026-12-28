import {randomUUID} from 'node:crypto';
import {sampleInfo,check} from './experiment.mjs';

const pending=row=>row.phase==='pending';
const live=row=>pending(row)||row.phase==='active';

function sequenceName(catalog,input,except){
  check(typeof input==='string' && input.trim() && input.trim().length<=64 && !/[\x00-\x1f]/.test(input),'请填写 1～64 个字符的序列名称');
  const name=input.trim();
  check(!catalog.some(s=>s!==except && s.name.toUpperCase()===name.toUpperCase()),'已有同名样品序列，请更换名称',409);
  return name;
}

// Preserve the old queue, including the in-flight row, without rewriting archived originals.
export function loadSequences(db,current){
  db.exec('BEGIN IMMEDIATE');
  try{
    if(!db.prepare('PRAGMA table_info(sequence)').all().some(col=>col.name==='catalog'))
      db.exec("ALTER TABLE sequence ADD COLUMN catalog TEXT NOT NULL DEFAULT '[]'");
    const saved=db.prepare('SELECT revision,data,catalog FROM sequence WHERE id=1').get();
    const rows=JSON.parse(saved.data),catalog=JSON.parse(saved.catalog);
    if(!catalog.length && (rows.length || current)){
      const legacy={id:randomUUID(),name:'原有样品序列',createdAt:current?.createdAt??new Date().toISOString()};
      catalog.push(legacy);
      if(current && !rows.some(r=>r.experimentId===current.id))
        rows.unshift({...sampleInfo(current),id:current.queueId??randomUUID(),phase:'active',experimentId:current.id});
      for(const row of rows) row.sequenceId=legacy.id;
      db.prepare('UPDATE sequence SET data=?,catalog=?,revision=revision+1 WHERE id=1').run(JSON.stringify(rows),JSON.stringify(catalog));
      saved.revision++;
      db.prepare('INSERT INTO sequence_events VALUES (?,?,?)').run(saved.revision,new Date().toISOString(),
        JSON.stringify({action:'migrate',sequenceId:legacy.id,ids:rows.map(r=>r.id)}));
    }
    if(current && !current.sequenceId){
      const row=rows.find(r=>r.experimentId===current.id);
      const group=catalog.find(s=>s.id===row?.sequenceId);
      check(group,'当前实验未关联到样品序列');
      Object.assign(current,{queueId:row.id,sequenceId:group.id,sequenceName:group.name});
    }
    db.exec('COMMIT');
    return {queue:rows,sequences:catalog,queueRevision:saved.revision};
  }catch(err){db.exec('ROLLBACK');throw err;}
}

function addRows(rows,items,sequenceId){
  check(Array.isArray(items) && items.length>0 && items.length<=200,'单次添加 1～200 个样品');
  const existing=new Set(rows.filter(live).map(r=>r.sample.toUpperCase()));
  for(const [i,raw] of items.entries()){
    try{
      const item=sampleInfo(raw);
      const key=item.sample.toUpperCase();
      check(!existing.has(key),'样品编号「'+item.sample+'」已在待测或当前实验中',409);
      existing.add(key);
      rows.push({...item,id:randomUUID(),sequenceId,phase:'pending',experimentId:null});
    } catch(err) {
      if(items.length>1) err.message='第 '+(i+1)+' 个样品，'+err.message;
      throw err;
    }
  }
}
export function updateRows(rows,catalog,body,current,history) {
  const {op,id,sequenceId}=body;
  if(op==='createSequence'){
    const name=sequenceName(catalog,body.name);
    catalog.push({id:randomUUID(),name,createdAt:new Date().toISOString()});
    return;
  }
  const group=catalog.find(s=>s.id===sequenceId);
  check(group,'请先创建并选择样品序列',404);
  const belongs=r=>r.sequenceId===sequenceId;
  if(op==='removeSequence'||op==='renameSequence'){
    check(!history.some(belongs) && current?.sequenceId!==sequenceId && !rows.some(r=>belongs(r)&&!pending(r)),
      '已有实验的序列不能改名或移除',409);
    if(op==='renameSequence') group.name=sequenceName(catalog,body.name,group);
    else{
      check(!rows.some(belongs),'仅允许移除空序列',409);
      catalog.splice(catalog.indexOf(group),1);
    }
    return;
  }
  if(op==='add') return addRows(rows,body.items,sequenceId);
  if(op==='clearDone') {
    for(let i=rows.length-1;i>=0;i--) if(belongs(rows[i])&&!live(rows[i])) rows.splice(i,1);
    return;
  }
  const index=rows.findIndex(row=>row.id===id && belongs(row));
  check(index>=0,'此序列中没有找到该样品',404);
  const row=rows[index];
  check(pending(row),'只能调整尚未开始的样品',409);
  if(op==='edit'){
    const item=sampleInfo(body.item);
    check(!rows.some(r=>r!==row && live(r) && r.sample.toUpperCase()===item.sample.toUpperCase()),'样品编号重复',409);
    Object.assign(row,item); return;
  }
  if(op==='remove') {rows.splice(index,1);return;}
  const positions=[];
  rows.forEach((r,i)=>{if(belongs(r)&&pending(r))positions.push(i);});
  if(op==='move'){
    check(Number.isInteger(body.to)&&body.to>=0&&body.to<positions.length,'无效的目标顺序');
    rows.splice(index,1);rows.splice(positions[body.to],0,row);return;
  }
  check(op==='start','未知序列操作');
  check(!current,'请先结束并归档当前实验',409);
  rows.splice(index,1);
  rows.splice(positions[0],0,row);
  row.phase='active';
  return row;
}
