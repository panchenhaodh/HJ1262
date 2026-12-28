import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync,mkdtempSync,rmdirSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {create,operate,panel} from '../lib/experiment.mjs';
import {start} from '../server.mjs';

const sample={sample:'未公开的编号',type:'ambient',initial:10,point:'未公开的点位'};
const info=(e,fields={})=>({id:e.id,revision:e.revision,project:'',date:'',temperature:'',humidity:'',...fields});
const wrong=task=>task.key==='A'?'B':'A';
const vote=(task,confidence)=>({taskId:task.taskId,choice:wrong(task),confidence});
const entry=({blind,choice,confidence,submittedAt})=>({blind,choice,confidence,submittedAt});
const sign=(e,fields={})=>({id:e.id,name:'张三',code:'A01',...fields});

test('完成后仅返回本人实际提交，末轮去重，日期取上海的分析起始日',()=>{
  const e=create(sample);
  e.createdAt='2024-02-28T16:00:00.000Z';
  for(let i=0;i<3;i++) {
    operate(e,'open',{},0);
    assert.equal(panel(e,2).personal,undefined);
    for(const task of e.tasks) operate(e,'vote',vote(task,i===1?'guess':'sure'),task.seat);
  }
  assert.equal(e.phase,'finished');
  const expected={
    id:e.id,seat:2,phase:'finished',project:'',date:'2024-02-29',confirmation:null,
    entries:e.steps.map(step=>entry(step.tasks[1]))
  };
  const restored=JSON.parse(JSON.stringify(e));
  assert.deepEqual(panel(restored,2).personal,expected);
  assert.equal(panel(restored,2).personal.entries.length,3);
  assert.deepEqual(panel(e,2,e.tasks[1]).personal,expected);
  for(const value of [sample.sample,sample.point,e.tasks[0].taskId,e.tasks[0].blind]) {
    assert.equal(JSON.stringify(panel(e,2)).includes(value),false);
  }
  // Existing on-disk experiments predate both new fields.
  delete restored.confirmations;
  delete restored.recordInfo;
  assert.deepEqual(panel(restored,2).personal,expected);
  operate(restored,'confirm',sign(restored),2);
  assert.equal(restored.confirmations[2].name,'张三');
  assert.equal(restored.recordInfo.date,expected.date);
  assert.equal(panel(restored,1).personal.confirmation,null);
});

test('终止时追加未满一轮的真实作答，未交、更换和异常记录不计入',()=>{
  const e=create(sample);
  operate(e,'open',{},0);
  for(const task of e.tasks) operate(e,'vote',vote(task,'sure'),task.seat);
  operate(e,'open',{},0);
  operate(e,'issue',{taskId:e.tasks[0].taskId,reason:'破袋'},1);
  operate(e,'replace',{seat:1,reason:'重新配气'},0);
  operate(e,'vote',vote(e.tasks[0],'guess'),1);
  assert.equal(panel(e,1).personal,undefined);
  operate(e,'stop',{reason:'中断'},0);
  assert.deepEqual(panel(e,1).personal.entries,[entry(e.steps[0].tasks[0]),entry(e.tasks[0])]);
  assert.deepEqual(panel(e,2).personal.entries,[entry(e.steps[0].tasks[1])]);
  assert.equal(panel(e,1).personal.phase,'stopped');
  for(const fields of [{temperature:'20'},{humidity:'0'}]) {
    assert.throws(()=>operate(e,'recordInfo',info(e,fields),0),{status:400});
  }
  operate(e,'archive',{},0);
  assert.equal(panel(e,1).personal,undefined);
  assert.throws(()=>operate(e,'confirm',sign(e),1),{status:409});
  assert.throws(()=>operate(e,'recordInfo',info(e),0),{status:409});
});

test('固定源待复核允许记录温湿度，校验字段、版本和确认后的锁定范围',()=>{
  const e=create({...sample,type:'source'});
  operate(e,'open',{},0);
  for(const task of e.tasks) operate(e,'vote',vote(task,null),task.seat);
  assert.equal(e.phase,'review');
  assert.deepEqual(panel(e,1).personal.entries,[entry(e.tasks[0])]);
  assert.equal(panel(e,5).personal,undefined);
  assert.throws(()=>operate(e,'confirm',sign(e),5),{status:403});
  for(const fields of [{id:undefined},{id:'别的记录'},{revision:undefined},{revision:e.revision-1}]) {
    assert.throws(()=>operate(e,'recordInfo',info(e,fields),0),{status:409});
  }
  for(const fields of [{project:'字'.repeat(81)},{project:[]},{date:'2025-02-29'},{date:'2024-13-01'},
    {date:'2024-2-2'},{date:null},{temperature:'-50.01'},{temperature:'80.01'},{temperature:0},
    {temperature:'1e1'},{temperature:'23.005'},{humidity:'-0.01'},{humidity:'100.01'},{humidity:'80%'}]) {
    assert.throws(()=>operate(e,'recordInfo',info(e,fields),0),{status:400});
  }
  const fixed={project:'焚烧监测',date:'2024-02-29',temperature:'-50.00',humidity:'100'};
  operate(e,'recordInfo',info(e,fixed),0);
  assert.deepEqual(e.recordInfo,fixed);
  const personal=panel(e,1).personal;
  assert.equal(personal.project,fixed.project);
  assert.equal(personal.date,fixed.date);
  assert.ok(!('temperature' in personal || 'humidity' in personal));
  for(const fields of [{name:''},{name:'张'.repeat(21)},{name:true},{code:' '},{code:'\u200b'},{code:'0'.repeat(13)}]) {
    assert.throws(()=>operate(e,'confirm',sign(e,fields),1),{status:400});
  }
  for(const fields of [{id:'其他'},{id:undefined},{project:''},{date:'2024-03-01'}]) {
    assert.throws(()=>operate(e,'confirm',sign(e,fields),1),{status:409});
  }
  operate(e,'confirm',sign(e,{name:' 张三 ',code:' A01 ',date:fixed.date,project:fixed.project}),1);
  const signed=panel(e,1).personal.confirmation;
  assert.deepEqual(signed,{name:'张三',code:'A01',at:e.confirmations[1].at});
  assert.ok(Number.isFinite(Date.parse(signed.at)));
  assert.throws(()=>operate(e,'confirm',sign(e,{code:'ａ０１'}),2),{status:409});
  for(const fields of [{project:'更名'},{date:'2024-02-28'}]) {
    assert.throws(()=>operate(e,'recordInfo',info(e,{...fixed,...fields}),0),{status:409});
  }
  operate(e,'recordInfo',info(e,{...fixed,temperature:'80',humidity:'0.00'}),0);
  assert.equal(e.recordInfo.temperature,'80');
  assert.equal(e.recordInfo.humidity,'0.00');
  assert.deepEqual(panel(e,1).personal.confirmation,signed);
});

test('本机 HTTP 确认分权、并发重试、事件推送、持久化及归档后只读',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'hj1262-records-'));
  const dbPath=join(folder,'test.sqlite');
  let app;
  const restart=async()=>{
    await app?.close();
    app=await start({port:0,host:'127.0.0.1',dbPath});
  };
  t.after(async()=>{
    await app?.close();
    for(const suffix of ['','-wal','-shm']) if(existsSync(dbPath+suffix)) unlinkSync(dbPath+suffix);
    rmdirSync(folder);
  });
  async function api(seat,path='state',body,status=200) {
    const response=await fetch(app.urls[seat]+'/api/'+path,{
      ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),
      signal:AbortSignal.timeout(5000)
    });
    const data=await response.json();
    assert.equal(response.status,status,data.error||path);
    return data;
  }
  await restart();
  const {roster}=await api(0,'roster',{op:'add',revision:0,members:[{name:'张三',code:'A01'}]});
  const memberId=roster.members[0].id;
  const {sequences}=await api(0,'queue',{op:'createSequence',name:'测试序列'});
  const sequenceId=sequences[0].id;
  const {queue}=await api(0,'queue',{op:'add',sequenceId,items:[sample]});
  await api(0,'queue',{op:'start',sequenceId,id:queue[0].id});
  const {current:e}=await api(0,'open',{});
  await api(1,'vote',vote(e.tasks[0],'sure'));
  await api(2,'vote',vote(e.tasks[1],'guess'));
  await api(1,'confirm',sign(e),409);
  const {current:running}=await api(0);
  await api(0,'recordInfo',info(running),409);
  const {current:stopped}=await api(0,'stop',{reason:'提前终止'});
  await api(0,'confirm',sign(e),403);
  await api(1,'recordInfo',info(stopped),403);
  await api(3,'confirm',sign(e),409);
  assert.equal((await api(3)).personal,undefined);
  const stream=await fetch(app.urls[1]+'/api/events',{signal:AbortSignal.timeout(8000)});
  const reader=stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending='';
  async function event() {
    for(;;) {
      const index=pending.indexOf('\n\n');
      if(index<0) {
        const {done,value}=await reader.read();
        assert.ok(!done);
        pending+=value;
        continue;
      }
      const line=pending.slice(0,index);
      pending=pending.slice(index+2);
      if(line.startsWith('data: ')) return JSON.parse(line.slice(6));
    }
  }
  const first=(await event()).personal;
  assert.equal(first.confirmation,null);
  assert.equal(first.project,'测试序列');
  assert.equal(stopped.recordInfo.project,first.project);
  await api(0,'recordInfo',info(stopped,{project:'手工覆盖'}),409);
  const {current:updated}=await api(0,'recordInfo',info(stopped,{project:undefined,date:'2026-01-03'}));
  const header=(await event()).personal;
  assert.equal(header.project,first.project);
  assert.equal(header.date,'2026-01-03');
  assert.deepEqual(header.roster,[{id:memberId,name:'张三',code:'A01'}]);
  const signed=fields=>sign(e,{memberId,project:header.project,date:header.date,...fields});
  await api(1,'confirm',sign(e),409);
  await api(1,'confirm',signed({project:''}),409);
  await api(1,'confirm',signed({date:'2026-01-04'}),409);
  const [original,retry]=await Promise.all([api(1,'confirm',signed()),api(1,'confirm',signed())]);
  assert.deepEqual(retry,original);
  assert.deepEqual(await event(),original);
  await reader.cancel();
  assert.equal((await api(2)).personal.confirmation,null);
  await api(1,'confirm',signed({name:'改签'}),409);
  await api(2,'confirm',signed({code:'a01'}),409);
  const {current:saved}=await api(0);
  assert.equal(saved.revision,updated.revision+1);
  assert.equal(saved.log.filter(row=>row.action==='confirm').length,1);
  assert.equal(saved.log.at(-1).revision,saved.revision);
  assert.deepEqual(saved.confirmations,{1:original.personal.confirmation});
  await restart();
  assert.deepEqual(await api(1),original);
  assert.deepEqual((await api(0)).current,saved);
  await api(0,'archive',{id:e.id,revision:saved.revision});
  assert.equal((await api(1)).personal,undefined);
  await api(1,'confirm',sign(e),409);
  await api(0,'recordInfo',info(saved),409);
  const archived=await api(0,'records/'+e.id);
  assert.deepEqual(archived.recordInfo,saved.recordInfo);
  assert.deepEqual(archived.confirmations,saved.confirmations);
});
