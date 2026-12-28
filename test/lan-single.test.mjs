import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {start} from '../server.mjs';
import {createLanGateway} from '../lib/lan-access.mjs';

test('内网单端口从样品序列发题，六个工位各自答题并向判定师汇总',async t=>{
  const host='192.168.42.23:18080';
  const lan=createLanGateway('192.168.42.23',18080);
  // 只在测试夹具中模拟网卡地址。实际监听回环随机端口，数据仅保存在内存中。
  const client=req=>({headers:req.headers,method:req.method,socket:{remoteAddress:'192.168.42.91'}});
  const gateway={
    enter:(req,res,path)=>lan.enter(client(req),res,path),
    authorized:req=>lan.authorized(client(req))
  };
  const app=await start({port:0,host:'127.0.0.1',dbPath:':memory:',gateway});
  t.after(()=>app.close());
  assert.equal(app.urls.length,1);
  const api=(seat,action='state',data,status=200)=>new Promise((resolve,reject)=>{
    const path=seat?'/seat/'+seat+'/api/':'/admin/api/';
    const req=request(app.urls[0]+path+action,{
      headers:{Host:host,Origin:'http://'+host,'Content-Type':'application/json'},
      method:data?'POST':'GET',signal:AbortSignal.timeout(5000)
    },res=>{
      let text='';
      res.setEncoding('utf8');
      res.on('error',reject);
      res.on('data',chunk=>{text+=chunk;});
      res.on('end',()=>{
        try { assert.equal(res.statusCode,status,text.slice(0,150));resolve(JSON.parse(text)); }
        catch(err){reject(err);}
      });
    });
    req.on('error',reject);
    req.end(data?JSON.stringify(data):undefined);
  });
  const create={op:'createSequence',name:'内网模拟'};
  await api(1,'queue',create,403);
  const {sequences}=await api(0,'queue',create);
  const sequenceId=sequences[0].id;
  const items=[{sample:'LAN-01',type:'ambient',initial:10,count:6,k:1}];
  const {queue}=await api(0,'queue',{op:'add',sequenceId,items});
  await api(0,'queue',{op:'start',sequenceId,id:queue[0].id});
  const {current}=await api(0,'open',{});
  assert.equal(current.tasks.length,6);
  await Promise.all(current.tasks.map(async ({seat,key})=>{
    const state=await api(seat);
    assert.equal(state.seat,seat);
    assert.equal(state.status,'open');
    assert.equal(Object.hasOwn(state,'key'),false);
    assert.equal(Object.hasOwn(state,'sample'),false);
    await api(seat,'vote',{taskId:state.taskId,choice:key,confidence:'sure'});
  }));
  const result=await api(0);
  assert.deepEqual(result.ports,[]);
  assert.deepEqual(result.online,Array(6).fill(true));
  assert.equal(result.current.round,2);
  assert.equal(result.current.phase,'ready');
  const members=current.tasks.map(({seat})=>({name:'模拟人员'+seat,code:'00'+seat}));
  const add={op:'add',revision:0,members};
  await api(6,'roster',add,403);
  const {roster}=await api(0,'roster',add);
  assert.equal(roster.members.length,6);
  for(const {seat} of current.tasks)assert.ok(!JSON.stringify(await api(seat)).includes('模拟人员'));
  const {current:ended}=await api(0,'stop',{reason:'联调验证身份选择'});
  const views=await Promise.all(current.tasks.map(({seat})=>api(seat)));
  assert.ok(views.every(v=>v.personal.roster.length===6));
  // 交叉分配工位，确保记录保存的是人员代号、而非工位序号。
  const confirmations=await Promise.all(views.map(({seat,personal})=>{
    const member=personal.roster[6-seat];
    return api(seat,'confirm',{id:personal.id,project:personal.project,date:personal.date,
      memberId:member.id,name:member.name,code:member.code});
  }));
  for(const view of confirmations){
    assert.equal(view.personal.roster,undefined);
    assert.equal(view.personal.confirmation.code,'00'+(7-view.seat));
  }
  await api(0,'archive',{id:ended.id});
  const archive=await api(0,'records/'+ended.id);
  for(const view of confirmations)assert.deepEqual(archive.confirmations[view.seat],view.personal.confirmation);
  assert.deepEqual((await api(0)).roster,roster);
});
