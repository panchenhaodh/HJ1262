import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {create,operate,sampleInfo} from '../lib/experiment.mjs';
import {restore} from '../tools/lan-transfer.mjs';
import {prepareUpgrade} from '../tools/start-upgrade.mjs';
import {start} from '../server.mjs';

function target(t) {
  const directory=mkdtempSync(join(tmpdir(),'hj1262-transfer-'));
  const path=join(directory,'synthetic.sqlite');
  t.after(()=>{
    for(const suffix of ['','-wal','-shm','-journal']) if(existsSync(path+suffix)) unlinkSync(path+suffix);
    rmdirSync(directory);
  });
  return path;
}
function synthetic() {
  const group={id:randomUUID(),name:'模拟序列',createdAt:new Date().toISOString()};
  const sequences=[group];
  const queue=['在测','待测','已终止','已清理'].map(sample=>({
    ...sampleInfo({sample,type:'ambient',initial:10}),id:randomUUID(),sequenceId:group.id,phase:'pending',experimentId:null
  }));
  function begin(row,archive) {
    const e={...create(row),queueId:row.id,sequenceId:group.id,sequenceName:group.name};
    delete e.confirmations; // A snapshot from before the confirmation feature.
    row.experimentId=e.id;
    row.phase=archive?'stopped':'active';
    operate(e,'open',{},0);
    operate(e,'vote',{taskId:e.tasks[0].taskId,choice:'B',confidence:'sure'},1);
    if(archive) {
      operate(e,'stop',{reason:'测试终止'},0);
      operate(e,'archive',{},0);
      delete e.recordInfo;
      delete e.confirmations;
    }
    return e;
  }
  const current=begin(queue[0],false);
  const records=[begin(queue[2],true),begin(queue.pop(),true)];
  const history=records.map(({id,sample,type,phase,closedAt,sequenceId,sequenceName})=>({
    id,sample,type,phase,closedAt,sequenceId,sequenceName,value:null,qualifier:null
  }));
  return {current,queue,sequences,queueRevision:17,history,records};
}
function syntheticRoster() {
  return {revision:12,members:[
    {id:randomUUID(),name:'测试甲',code:'TEST-01',active:true},
    {id:randomUUID(),name:'测试乙',code:'TEST-02',active:false}
  ]};
}

test('恢复保留当前作答、已清理的历史及原始顺序，只新增一条来源说明，启动后可接续',async t=>{
  const dbPath=target(t),snapshot=synthetic();
  snapshot.records.reverse();
  const copy=structuredClone(snapshot);
  assert.deepEqual(restore(snapshot,dbPath),{records:2,current:snapshot.current.id,queue:3,sequences:1,queueRevision:17});
  assert.deepEqual(snapshot,copy);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try {
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='roster'").get(),undefined);
    const events=db.prepare('SELECT * FROM sequence_events').all();
    assert.equal(events.length,1);
    assert.equal(events[0].revision,17);
    assert.equal(JSON.parse(events[0].details).source,'snapshot');
    assert.match(JSON.parse(events[0].details).note,/从状态快照恢复/);
  } finally {db.close();}
  const app=await start({port:0,dbPath,host:'127.0.0.1'});
  try {
    async function api(path,body) {
      const response=await fetch(app.urls[0]+'/api/'+path,{
        ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),
        signal:AbortSignal.timeout(5000)
      });
      assert.equal(response.status,200);
      return response.json();
    }
    const state=await api('state');
    for(const key of ['current','queue','sequences','queueRevision','history']) assert.deepEqual(state[key],snapshot[key]);
    for(const record of snapshot.records) assert.deepEqual(await api('records/'+record.id),record);
    await api('stop',{reason:'终止模拟'});
    const archived=await api('archive',{id:snapshot.current.id});
    assert.equal(archived.current,null);
    assert.equal(archived.queueRevision,18);
  } finally {await app.close();}
});

test('不覆盖现存库，不接触已有的辅助文件，序列化中断只清理此次新文件',t=>{
  const path=target(t),snapshot=synthetic();
  writeFileSync(path,'existing');
  assert.throws(()=>restore(snapshot,path),{code:'EEXIST'});
  assert.equal(readFileSync(path,'utf8'),'existing');
  unlinkSync(path);
  writeFileSync(path+'-wal','prior');
  assert.throws(()=>restore(snapshot,path));
  assert.equal(readFileSync(path+'-wal','utf8'),'prior');
  assert.ok(!existsSync(path));
  unlinkSync(path+'-wal');
  snapshot.current.unserializable=1n;
  assert.throws(()=>restore(snapshot,path),TypeError);
  assert.deepEqual(readdirSync(join(path,'..')),[]);
});

test('缺项、ID 冲突、队列关联错误或历史不符时不产生数据库',t=>{
  const path=target(t);
  for(const change of [
    s=>delete s.current,s=>s.queueRevision=-1,s=>s.records.pop(),s=>s.records.push(s.records[0]),
    s=>s.history[0].sample='错误',s=>s.history[0].qualifier='<',s=>s.history[0].id=randomUUID(),
    s=>s.records[0].id=s.current.id,s=>delete s.records[0].tasks,s=>delete s.records[0].archivedAt,
    s=>s.queue[0].id='invalid',s=>s.queue[1].id=s.queue[0].id,s=>s.queue[1].sample=s.queue[0].sample,
    s=>s.current=null,s=>s.current.id=randomUUID(),s=>s.current.sequenceName='错误',
    s=>s.current.queueId=s.queue[1].id,s=>s.queue[0].experimentId=null,s=>s.queue[2].phase='review',
    s=>s.sequences=[],s=>s.queue[1].sequenceId=randomUUID(),s=>s.queue[1].phase='active',
    s=>s.current.type='fugitive',s=>s.queue[2].experimentId=s.records[1].id
  ]) {
    const snapshot=synthetic();
    change(snapshot);
    assert.throws(()=>restore(snapshot,path),String(change));
    assert.equal(existsSync(path),false);
  }
});

function simulated(t,roster) {
  const snapshot=synthetic(),dbPath=target(t),logs=[];
  if(roster!==undefined) snapshot.roster=roster;
  const env={LAB_DOCKER:'0',LAB_LAN_TEST:'1',LAB_LAN_SINGLE:'1',LAB_LAN_IP:'192.168.42.23',LAB_PORT:'18080',
    LAB_TRANSFER_SHA256:createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')};
  const unavailable=()=>new TypeError('fetch failed',{cause:Object.assign(new Error(),{code:'ECONNREFUSED'})});
  const poll={round:0,down:new Set([1,2,3])};
  const requests=[];
  const request=async(url,options)=>{
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.ok(url.startsWith('http://192.168.42.23:18080/admin/api/'));
    const path=url.split('/api/')[1];
    requests.push(path);
    if(poll.down.has(poll.round)) throw unavailable();
    const {records,...state}=snapshot;
    const result=path==='state'?{...state,online:[poll.round%2===0],ports:[]}:
      records.find(record=>path==='records/'+record.id);
    assert.ok(result);
    return {status:200,json:async()=>structuredClone(result)};
  };
  async function wait(ms) {
    assert.equal(ms,2000);
    assert.equal(existsSync(dbPath),false);
    assert.ok(++poll.round<10);
  }
  return {snapshot,poll,logs,requests,unavailable,args:{env,dbPath,request,wait,log:line=>logs.push(line)}};
}

test('启动器仅访问模拟请求，先验证再等待连续三次拒绝连接，重启跳过迁移',async t=>{
  const {snapshot,poll,logs,requests,args}=simulated(t);
  poll.down=new Set([1,2,4,5,6]);
  await prepareUpgrade(args);
  assert.equal(poll.round,6);
  assert.deepEqual(logs,['TRANSFER_READY','TRANSFER_RESTORED']);
  assert.deepEqual(requests.slice(0,3),['state',...snapshot.history.map(row=>'records/'+row.id)]);
  const count=requests.length;
  assert.ok(existsSync(args.dbPath));
  await prepareUpgrade(args);
  assert.equal(requests.length,count);
  assert.equal(logs.length,2);
});

test('新版快照在 records 后计算名单摘要，保留空名单、停用人员、顺序和独立版本',async t=>{
  for(const roster of [{revision:0,members:[]},syntheticRoster()]) {
    const {args,requests,logs}=simulated(t,roster);
    await prepareUpgrade(args);
    assert.deepEqual(logs,['TRANSFER_READY','TRANSFER_RESTORED']);
    const db=new DatabaseSync(args.dbPath,{readOnly:true});
    try {
      const rows=db.prepare('SELECT id,revision,data FROM roster').all();
      assert.equal(rows.length,1);
      assert.equal(rows[0].id,1);
      assert.equal(rows[0].revision,roster.revision);
      assert.equal(rows[0].data,JSON.stringify(roster.members));
      assert.equal(db.prepare('SELECT revision FROM sequence').get().revision,17);
    } finally {db.close();}
    const count=requests.length;
    await prepareUpgrade(args);
    assert.equal(requests.length,count);
  }
});

test('恢复前拒绝损坏的名单、重复成员及全半角重复代号，不生成目标数据库',t=>{
  const path=target(t);
  for(const change of [
    s=>s.roster=null,s=>s.roster.revision=-1,s=>s.roster.revision=1.5,s=>s.roster.members={},
    s=>s.roster.extra='unexpected',s=>s.roster.members[0].id='invalid',
    s=>s.roster.members[0].id=s.roster.members[1].id,s=>s.roster.members[1].code='ｔｅｓｔ-01',
    s=>s.roster.members[0].name='',s=>s.roster.members[0].code='x'.repeat(13),
    s=>s.roster.members[0].name='甲\n乙',s=>s.roster.members[0].active=1,
    s=>delete s.roster.members[0].active,s=>s.roster.members[1].secret='unexpected'
  ]) {
    const snapshot={...synthetic(),roster:syntheticRoster()};
    change(snapshot);
    assert.throws(()=>restore(snapshot,path),String(change));
    assert.equal(existsSync(path),false);
  }
});

test('名单在迁移期间新增、改变或消失均停止，重启发现名单损坏时也不再拉取',async t=>{
  for(const change of ['add','edit','remove']) {
    const {args,poll,snapshot,logs}=simulated(t,change==='add'?undefined:syntheticRoster());
    poll.down.clear();
    const wait=args.wait;
    args.wait=async ms=>{
      await wait(ms);
      if(change==='add') snapshot.roster=syntheticRoster();
      if(change==='edit') snapshot.roster.members[0].active=false;
      if(change==='remove') delete snapshot.roster;
    };
    await assert.rejects(prepareUpgrade(args),/TRANSFER_CHANGED/);
    assert.deepEqual(logs,['TRANSFER_READY']);
    assert.equal(existsSync(args.dbPath),false);
  }
  const {args,requests}=simulated(t,syntheticRoster());
  await prepareUpgrade(args);
  const count=requests.length;
  const db=new DatabaseSync(args.dbPath);
  try {db.exec("UPDATE roster SET data='[{}]' WHERE id=1");}
  finally {db.close();}
  await assert.rejects(prepareUpgrade(args));
  assert.equal(requests.length,count);
});

test('启动器拒绝错误环境、无首次快照、超时、HTTP 错误、状态或归档任一变化',async t=>{
  for(const key of ['LAB_DOCKER','LAB_LAN_TEST','LAB_LAN_SINGLE','LAB_LAN_IP','LAB_PORT','LAB_TRANSFER_SHA256']) {
    const {args,requests}=simulated(t);
    args.env[key]='invalid';
    await assert.rejects(prepareUpgrade(args));
    assert.deepEqual(requests,[]);
  }
  for(const mode of ['wrongHash','firstRefused','http','timeout','changed','record','partial','cancel']) {
    const {args,poll,snapshot,logs,unavailable}=simulated(t);
    poll.down.clear();
    const request=args.request;
    const controller=new AbortController();
    args.signal=controller.signal;
    if(mode==='wrongHash') args.env.LAB_TRANSFER_SHA256='0'.repeat(64);
    if(mode==='firstRefused') poll.down.add(0);
    args.request=async(url,options)=>{
      if(poll.round) {
        if(mode==='http') return {status:503};
        if(mode==='timeout') throw Object.assign(new Error(),{code:'ETIMEDOUT'});
        if(mode==='changed') snapshot.queueRevision++;
        if(mode==='record') snapshot.records[0].log.push({action:'changed'});
        if(mode==='partial' && url.includes('/records/')) throw unavailable();
        if(mode==='cancel') controller.abort();
      }
      return request(url,options);
    };
    await assert.rejects(prepareUpgrade(args));
    assert.ok(!existsSync(args.dbPath));
    assert.deepEqual(logs,['wrongHash','firstRefused'].includes(mode)?[]:['TRANSFER_READY']);
  }
  for(const content of ['','foreign database']) {
    const {args,requests}=simulated(t);
    writeFileSync(args.dbPath,content);
    await assert.rejects(prepareUpgrade(args));
    assert.equal(readFileSync(args.dbPath,'utf8'),content);
    assert.deepEqual(requests,[]);
  }
});
