import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,unlinkSync,rmdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {start} from '../server.mjs';

async function lab(t){
  const dir=mkdtempSync(join(tmpdir(),'hj-roster-')),dbPath=join(dir,'lab.sqlite');
  let server;
  async function restart(){
    await server?.close();
    server=await start({port:0,dbPath});
  }
  t.after(async()=>{
    await server?.close();
    for(const suffix of ['','-wal','-shm'])if(existsSync(dbPath+suffix))unlinkSync(dbPath+suffix);
    rmdirSync(dir);
  });
  await restart();
  async function api(seat,path='state',body,status=200){
    const response=await fetch(server.urls[seat]+'/api/'+path,body?
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    const data=await response.json();
    assert.equal(response.status,status,data.error||path);
    return data;
  }
  const change=async (params,status)=>(await api(0,'roster',params,status)).roster;
  const add=(members,revision=0,status)=>change({op:'add',members,revision},status);
  async function experiment(){
    const {sequences}=await api(0,'queue',{op:'createSequence',name:'名单测试'});
    const sequenceId=sequences[0].id;
    const {queue}=await api(0,'queue',{op:'add',sequenceId,items:[{type:'ambient',sample:'测试件',initial:10}]});
    await api(0,'queue',{op:'start',sequenceId,id:queue[0].id});
    const {current:e}=await api(0,'open',{});
    for(const task of e.tasks.slice(0,2))
      await api(task.seat,'vote',{taskId:task.taskId,choice:'A',confidence:'sure'});
    return e;
  }
  const stop=async ()=>(await api(0,'stop',{reason:'测试工位选择'})).current;
  return {api,restart,change,add,experiment,stop,url:i=>server.urls[i]};
}
const alice={name:'模拟甲',code:'001'},bob={name:'模拟乙',code:'X02'};
const payload=(e,m)=>({id:e.id,project:e.recordInfo.project,date:e.recordInfo.date,
  memberId:m.id,name:m.name,code:m.code});

test('名单仅由判定师维护，批次原子写入，代号唯一并保留前导零，版本冲突不覆盖',async t=>{
  const {api,change,add,restart,url}=await lab(t);
  assert.deepEqual((await api(0)).roster,{revision:0,members:[]});
  await api(1,'roster',{op:'add',members:[alice],revision:0},403);
  for(const asset of ['roster.js','roster.css']){
    assert.equal((await fetch(url(1)+'/'+asset)).status,404);
    assert.equal((await fetch(url(0)+'/'+asset)).status,200);
  }
  for(const invalid of [[],[null],[{name:'',code:'12'}],[{name:'测试',code:12}],
    [{name:'A'.repeat(21),code:'001'}],[{name:'A',code:'a'.repeat(13)}],[{name:'A',code:'a\nb'}]])
    await add(invalid,0,400);
  await add([alice,bob,{name:'同号',code:'ｘ０２'}],0,409);
  assert.equal((await api(0)).roster.members.length,0);
  const roster=await add([{name:' 模拟甲 ',code:' 001 '},bob,{name:'模拟甲',code:'003'}]);
  assert.equal(roster.members.length,3);
  const [a,b]=roster.members;
  assert.equal(a.code,'001');
  assert.equal(a.name,alice.name);
  await change({op:'status',id:a.id,active:false,revision:0},409);
  await change({op:'edit',id:a.id,name:'修改',code:'x02',revision:1},409);
  await change({op:'status',id:a.id,active:0,revision:1},400);
  await change({op:'status',id:a.id,active:false,revision:1});
  await add([{name:'新成员',code:'００１'}],2,409);
  const edited=await change({op:'edit',id:b.id,name:'新姓名',code:'00b',revision:2});
  assert.deepEqual(edited.members[1],{id:b.id,active:true,name:'新姓名',code:'00b'});
  await restart();
  assert.deepEqual((await api(0)).roster,edited);
  const enabled=await change({op:'status',id:a.id,active:true,revision:3});
  assert.deepEqual(enabled.members[0],a);
  assert.equal((await api(0)).queueRevision,0);
});

test('工位仅在待本人确认时获得启用名单，拒绝手填、篡改、停用和失效绑定',async t=>{
  const {api,add,change,experiment,stop}=await lab(t);
  const {members:[a,b]}=await add([alice,bob]);
  assert.ok(!JSON.stringify(await api(1)).includes(alice.name));
  await experiment();
  for(const seat of [1,3])assert.ok(!JSON.stringify(await api(seat)).includes(alice.name));
  const e=await stop();
  assert.equal((await api(3)).personal,undefined);
  assert.deepEqual((await api(1)).personal.roster.map(p=>p.code),['001','X02']);
  const sign=payload(e,a);
  for(const patch of [{memberId:undefined},{memberId:'错误'},{memberId:b.id},{name:b.name},{code:b.code}])
    await api(1,'confirm',{...sign,...patch},409);
  await change({op:'status',revision:1,id:a.id,active:false});
  assert.deepEqual((await api(1)).personal.roster.map(p=>p.code),[bob.code]);
  await api(1,'confirm',sign,409);
  await change({op:'edit',revision:2,id:b.id,name:b.name,code:'B4'});
  await api(1,'confirm',payload(e,b),409);
  assert.deepEqual((await api(0)).current.confirmations,{});
  await change({op:'status',revision:3,id:b.id,active:false});
  assert.deepEqual((await api(1)).personal.roster,[]);
  await api(1,'confirm',sign,409);
});

test('同场不能跨工位重复确认，名单变更不影响已签快照或后续打印',async t=>{
  const {api,change,add,experiment,stop,restart}=await lab(t);
  await experiment();
  const e=await stop();
  assert.deepEqual((await api(1)).personal.roster,[]);
  const {members:[a,b]}=await add([alice,bob]);
  const sign=payload(e,a);
  const signed=await api(1,'confirm',sign);
  assert.equal(signed.personal.roster,undefined);
  assert.equal(signed.personal.confirmation.memberId,a.id);
  assert.deepEqual((await api(2)).personal.roster.map(m=>m.id),[b.id]);
  await api(2,'confirm',sign,409);
  const edited=await change({op:'edit',id:a.id,revision:1,name:'新姓名',code:'100'});
  await api(2,'confirm',payload(e,edited.members[0]),409);
  await api(1,'confirm',payload(e,edited.members[0]),409);
  await change({op:'status',id:a.id,revision:2,active:false});
  assert.deepEqual(await api(1,'confirm',sign),signed);
  await api(2,'confirm',payload(e,b));
  await api(0,'archive',{id:e.id});
  await restart();
  const archived=await api(0,'records/'+e.id);
  assert.deepEqual(archived.confirmations[1],signed.personal.confirmation);
  assert.equal(archived.confirmations[1].code,'001');
  assert.equal(archived.confirmations[1].name,alice.name);
  assert.equal(archived.log.filter(row=>row.action==='confirm').length,2);
  assert.equal((await api(1)).personal,undefined);
});
