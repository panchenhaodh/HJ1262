import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveSelection,loadArchives} from '../public/archive-desk.js';

const rows=['B','A','B','C','A','A','C'].map((sequenceId,n)=>({
  id:String(n),sample:'HJ-0'+n,sequenceId,sequenceName:'序列'+sequenceId
}));
const full=path=>({...rows.at(Number(path.split('/')[1])),archivedAt:'2026-12-25T12:00:00Z'});

test('跨序列和编号筛选可保留选择，取消当页不影响其他条目，打印顺序遵循列表',()=>{
  const s=archiveSelection();
  s.group('A');
  for(const row of s.filter(rows))s.set(row.id,true);
  s.group('');
  s.search('hj-00');
  assert.deepEqual(s.filter(rows),[rows[0]]);
  s.set('0',true);
  s.set('0',true);
  assert.deepEqual(s.chosen(rows),[rows[0],rows[1],rows[4],rows[5]]);
  s.search(' 序列a ');
  for(const row of s.filter(rows))s.set(row.id,false);
  assert.deepEqual(s.chosen(rows),[rows[0]]);
  s.reset();
  assert.deepEqual(s.filter(rows),rows);
  assert.deepEqual(s.chosen(rows),[]);
});
test('批量读取每批最多 3 场，响应先后不影响顺序',async()=>{
  const progress=[];
  let inFlight=0,max=0;
  const read=async path=>{
    const row=full(path);
    max=Math.max(max,++inFlight);
    await new Promise(resolve=>setTimeout(resolve,4-Number(row.id)%3));
    inFlight--;
    return row;
  };
  const result=await loadArchives(rows,read,()=>true,n=>progress.push(n));
  assert.equal(max,3);
  assert.deepEqual(progress,[3,6,7]);
  assert.deepEqual(result.map(r=>r.sample),rows.map(r=>r.sample));
});
test('中途关闭、读取失败、混入未归档或错配原件时，不返回残缺批次',async()=>{
  const args=[()=>true,()=>{}];
  await assert.rejects(loadArchives([],full,...args),/请先勾选/);
  for(const bad of [{archivedAt:null},{id:'0'},{sample:'另一件'}]){
    await assert.rejects(loadArchives(rows,p=>p==='records/4'?{...full(p),...bad}:full(p),...args),/HJ-04/);
  }
  const fail=async p=>{if(p==='records/2')throw Error('offline');return full(p);};
  await assert.rejects(loadArchives(rows,fail,...args),/取消整批/);
  let requests=0;
  assert.equal(await loadArchives(rows,p=>{requests++;return full(p);},()=>requests<3,()=>assert.fail()),null);
  assert.equal(requests,3);
});
