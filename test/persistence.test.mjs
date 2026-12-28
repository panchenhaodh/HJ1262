import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,unlinkSync,rmdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {start} from '../server.mjs';

test('关闭重开后恢复多个序列、气袋分配和回执，归档后仍可查找所属序列',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'hj1262-roundtrip-'));
  const dbPath=join(folder,'sequence.sqlite');
  let app;
  t.after(async()=>{
    await app?.close();
    for(const suffix of ['','-shm','-wal']) if(existsSync(dbPath+suffix)) unlinkSync(dbPath+suffix);
    rmdirSync(folder);
  });
  const restart=async()=>{
    await app?.close();
    app=await start({port:0,dbPath});
  };
  async function api(i,path='state',data) {
    const response=await fetch(app.urls[i]+'/api/'+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{});
    assert.equal(response.status,200);
    return response.json();
  }
  await restart();
  const items=['T-1','T-2','T-3'].map(sample=>({sample,type:'ambient',initial:10}));
  const first=await api(0,'queue',{op:'createSequence',name:'第一批'});
  const sequenceId=first.sequences[0].id;
  const {queue}=await api(0,'queue',{op:'add',sequenceId,items});
  const second=await api(0,'queue',{op:'createSequence',name:'第二批'});
  const otherId=second.sequences.at(-1).id;
  await api(0,'queue',{op:'add',sequenceId:otherId,items:[{...items[0],sample:'T-4'}]});
  await api(0,'queue',{op:'createSequence',name:'预留空序列'});
  await api(0,'queue',{op:'start',sequenceId,id:queue[0].id});
  await api(0,'open',{});
  await api(0,'queue',{op:'move',sequenceId,id:queue[2].id,to:0});
  const panel=await api(1);
  const vote={taskId:panel.taskId,choice:'A',confidence:'sure'};
  const receipt=await api(1,'vote',vote);
  const before=await api(0);
  await restart();
  const after=await api(0);
  assert.deepEqual(after.sequences,before.sequences);
  assert.deepEqual(after.sequences.map(seq=>seq.name),['第一批','第二批','预留空序列']);
  assert.deepEqual(after.queue,before.queue);
  assert.deepEqual(after.current,before.current);
  assert.equal(after.current.sequenceId,sequenceId);
  assert.equal(after.current.sequenceName,'第一批');
  assert.deepEqual(await api(1),receipt);
  assert.equal((await api(1,'vote',vote)).receipt,receipt.receipt);
  assert.deepEqual((await api(0)).current,before.current);
  await api(0,'stop',{reason:'重启测试'});
  await api(0,'archive',{});
  await restart();
  const restored=await api(0);
  assert.equal(restored.current,null);
  assert.deepEqual(restored.sequences,before.sequences);
  const pending=id=>restored.queue.filter(row=>row.sequenceId===id && row.phase==='pending').map(row=>row.sample);
  assert.deepEqual(pending(sequenceId),['T-3','T-2']);
  assert.deepEqual(pending(otherId),['T-4']);
  assert.deepEqual(pending(restored.sequences[2].id),[]);
  const previous=await api(0,'records/'+restored.history[0].id);
  assert.equal(previous.sequenceId,sequenceId);
  assert.equal(previous.sequenceName,'第一批');
  assert.equal(previous.tasks[0].choice,'A');
  assert.equal(previous.result.reason,'重启测试');
});
