import {createServer} from 'node:http';
import {createServer as createSecureServer} from 'node:https';
import {once} from 'node:events';
import {isIPv4} from 'node:net';
import {mkdirSync, readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {check, create, operate, panel, priorVote} from './lib/experiment.mjs';
import {examples} from './lib/examples.mjs';
import {loadSequences,updateRows} from './lib/sequence.mjs';
import {openRoster} from './lib/roster.mjs';
import {allowLanRequest,createLanGateway} from './lib/lan-access.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const lan=process.env.LAB_LAN_IP || '127.0.0.1';
const lanTest=process.env.LAB_LAN_TEST==='1';
if(lan!=='127.0.0.1' && (!isIPv4(lan) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lan)))
  throw new Error('LAB_LAN_IP 仅支持本机回环地址或指定的内网 IPv4 地址');
const names=['判定师',...Array.from({length:6},(_,i)=>'嗅辨员 0'+(i+1))];
const actions=[['key','open','stop','archive','replace','queue','recordInfo','roster'],['issue','vote','confirm']];
const assets=[
  {'/':'index.html','/app.css':'app.css','/app.js':'app.js','/air.svg':'air.svg','/import.mjs':'import.mjs','/sequence.js':'sequence.js','/sequence.css':'sequence.css',
    '/roster.js':'roster.js','/roster.css':'roster.css',
    '/archive-desk.js':'archive-desk.js','/result-layout.js':'result-layout.js','/record-desk.js':'record-desk.js','/record-print.js':'record-print.js',
    '/JL071.svg':'JL071.svg','/JL072.svg':'JL072.svg','/JL074.svg':'JL074.svg'},
  {'/':'panel.html','/panel.js':'panel.js','/panel.css':'panel.css'}
];
function json(res,data,status=200) {
  res.writeHead(status,{'Content-Type':'application/json;charset=utf-8'});
  res.end(JSON.stringify(data));
}
async function read(req) {
  check(req.headers['content-type']?.split(';')[0].trim()==='application/json','仅接收 JSON',415);
  let size=0; const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    check(size<=256*1024,'请求内容过长',413);
    chunks.push(chunk);
  }
  let body;
  try {body=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {check(false,'请求格式错误');}
  check(body && typeof body==='object' && !Array.isArray(body),'参数格式不正确');
  return body;
}

export async function start({port=8080,host='127.0.0.1',dbPath=resolve(root,'data','simulation.sqlite'),gateway=null,tls=null}={}) {
  check(!tls||gateway,'HTTPS 模式要求启用访问认证');
  if(dbPath!==':memory:') mkdirSync(dirname(dbPath),{recursive:true});
  const db=new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS experiments (
      id TEXT PRIMARY KEY, data TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX IF NOT EXISTS one_active ON experiments(archived) WHERE archived=0;
    CREATE TABLE IF NOT EXISTS sequence(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER, data TEXT);
    INSERT OR IGNORE INTO sequence (id,revision,data) VALUES (1,0,'[]');
    CREATE TABLE IF NOT EXISTS sequence_events(revision INTEGER PRIMARY KEY, at TEXT, details TEXT);`);
  const logQueue=db.prepare('INSERT INTO sequence_events VALUES (?,?,?)');
  const active=db.prepare('SELECT data FROM experiments WHERE archived=0');
  const archive=db.prepare('SELECT data FROM experiments WHERE archived=1 AND id=?');
  const archived=db.prepare(`SELECT id,json_extract(data,'$.sample') sample,json_extract(data,'$.type') type,
    json_extract(data,'$.phase') phase,json_extract(data,'$.closedAt') closedAt,
    json_extract(data,'$.sequenceId') sequenceId,json_extract(data,'$.sequenceName') sequenceName,
    json_extract(data,'$.result.value') value,json_extract(data,'$.result.qualifier') qualifier
    FROM experiments WHERE archived=1 ORDER BY rowid DESC`);
  const save=db.prepare(`INSERT INTO experiments (id,data,archived) VALUES (?,?,?)
    ON CONFLICT(id) DO UPDATE SET data=excluded.data,archived=excluded.archived
    WHERE experiments.archived=0 AND json_extract(excluded.data,'$.revision')=json_extract(experiments.data,'$.revision')+1`);
  let current=JSON.parse(active.get()?.data??'null');
  let {queue,sequences,queueRevision}=loadSequences(db,current);
  const roster=openRoster(db);
  const saveQueue=db.prepare('UPDATE sequence SET data=?,catalog=?,revision=revision+1 WHERE id=1 AND revision=?');
  let history=archived.all();
  const servers=[],urls=[],streams=Array.from({length:7},()=>new Set());
  const watchers=Array(7).fill(null);
  function seen(seat){
    const wasOnline=Boolean(watchers[seat]);
    clearTimeout(watchers[seat]);
    watchers[seat]=setTimeout(()=>{watchers[seat]=null;publish(true);},10000);
    watchers[seat].unref();
    if(!wasOnline) publish(true);
  }
  function snapshot(seat,previous=null){
    if(!seat)return {current,history,queue,sequences,queueRevision,roster:roster.state,
      online:streams.map((s,i)=>s.size>0||Boolean(watchers[i])).slice(1),ports:gateway?[]:servers.map(s=>s.address()?.port)};
    const view=panel(current,seat,previous);
    if(view.personal && !view.personal.confirmation)view.personal.roster=roster.choices(current);
    return view;
  }
  function stillAllowed(res,seat){
    if(!gateway||gateway.authorized(res.req,seat)) return true;
    streams[seat].delete(res);
    res.end();
    return false;
  }
  function publish(onlyManager=false) {
    streams.forEach((group,seat)=>{
      if(!group.size || (onlyManager && seat)) return;
      const data=JSON.stringify(snapshot(seat));
      for (const res of group) {
        if(!stillAllowed(res,seat)||res.lastData===data) continue;
        res.lastData=data;
        res.write('data: '+data+'\n\n');
      }
    });
  }
  const ping=setInterval(()=>{
    for(const [seat,group] of streams.entries()) for(const res of group) if(stillAllowed(res,seat)) res.write(': heartbeat\n\n');
  },15000);
  ping.unref();

  // Mutations from all seven ports share a synchronous, single-writer commit.
  // A successful response means the snapshot, answers and operation log are durable.
  function commit(seat,action,body) {
    if(action==='roster'){
      roster.update(body);
      publish();
      return snapshot(seat);
    }
    if(action==='confirm')body=roster.bind(current,seat,body);
    if(action==='vote') {
      const old=priorVote(current,seat,body.taskId);
      if(old) {
        check(old.choice===body.choice && old.confidence===(body.confidence??null),'本轮已有不同答案，无法覆盖',409);
        return snapshot(seat,old);
      }
    }
    let next,detail='',rows,catalog;
    if(action==='queue'||action==='archive') {
      check(body.queueRevision===undefined||body.queueRevision===queueRevision,'序列已更新，请重新核对顺序',409);
      rows=structuredClone(queue);
      catalog=structuredClone(sequences);
    }
    if(action==='queue') {
      const item=updateRows(rows,catalog,body,current,history);
      if(item){
        const group=catalog.find(s=>s.id===item.sequenceId);
        next=create(item);
        item.experimentId=next.id;
        next.queueId=item.id;
        next.sequenceId=group.id;
        next.sequenceName=group.name;
        detail='样品序列 · '+group.name;
        action='create';
      }
    } else {
      next=structuredClone(current);
      detail=operate(next,action,body,seat);
      if(action==='confirm' && detail===null) return snapshot(seat);
      if(action==='archive') {
        const item=rows.find(row=>row.experimentId===next.id);
        if(item) item.phase=next.phase;
      }
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      if(next) {
        const before=current??next;
        next.log.push({at:new Date().toISOString(),by:names[seat],action,detail,run:before.run,
          round:before.round,dilution:before.dilution,revision:next.revision});
        check(save.run(next.id,JSON.stringify(next),Number(action==='archive')).changes===1,'数据已变更，请重新载入',409);
      }
      if(rows) {
        check(saveQueue.run(JSON.stringify(rows),JSON.stringify(catalog),queueRevision).changes===1,'序列已变更，请重新载入',409);
        const byId=new Map(rows.map(r=>[r.id,r]));
        const sequenceId=body.op==='createSequence'?catalog.at(-1).id:next?.sequenceId??body.sequenceId;
        logQueue.run(queueRevision+1,new Date().toISOString(),JSON.stringify({
          action:action==='queue'?body.op:action,experimentId:next?.id,sequenceId,
          before:sequences.find(s=>s.id===sequenceId),after:catalog.find(s=>s.id===sequenceId),
          removedOrEdited:queue.filter(a=>a.sequenceId===sequenceId && JSON.stringify(a)!==JSON.stringify(byId.get(a.id))),
          ids:rows.filter(r=>r.sequenceId===sequenceId).map(r=>r.id)
        }));
      }
      db.exec('COMMIT');
    } catch(err) {db.exec('ROLLBACK');throw err;}
    if(rows) {queue=rows;sequences=catalog;queueRevision++;}
    if(next) current=action==='archive'?null:next;
    if(action==='archive') history=archived.all();
    publish();
    return snapshot(seat);
  }
  async function handle(req,res,seat) {
    const h=req.headers.host??'';
    const mainPort=servers[0].address()?.port;
    const hostName=h.split(':')[0];
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','no-store');
    let path=req.url.split('?')[0];
    if(gateway){
      const route=await gateway.enter(req,res,path);
      if(!route){publish(true);return;}
      ({seat,path}=route);
    }else{
      if(lanTest)check(allowLanRequest(req.socket.remoteAddress,h,servers[seat].address().port,lan),'仅限实验室内网模拟访问',403);
      check(['127.0.0.1','localhost',lan].includes(hostName) && h===hostName+':'+servers[seat].address().port,'仅允许已配置的模拟地址',403);
      const csp="default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; "+
        (seat?'frame-ancestors http://'+hostName+':'+mainPort:"frame-ancestors 'none'; frame-src http://"+hostName+':*');
      res.setHeader('Content-Security-Policy',csp);
    }
    const role=seat?1:0;
    if(req.method==='GET') {
      if(Object.hasOwn(assets[role],path)) {
        const file=assets[role][path];
        const type={html:'text/html',js:'text/javascript',mjs:'text/javascript',css:'text/css',svg:'image/svg+xml'}[file.split('.').pop()];
        const data=readFileSync(resolve(root,'public',file));
        res.writeHead(200,{'Content-Type':type+';charset=utf-8'});
        return res.end(data);
      }
      if(path==='/favicon.ico') {res.writeHead(204);return res.end();}
      if(path==='/api/state') {
        if(gateway && seat) seen(seat);
        return json(res,snapshot(seat));
      }
      if(path==='/api/events') {
        res.writeHead(200,{'Content-Type':'text/event-stream;charset=utf-8','Connection':'keep-alive','X-Accel-Buffering':'no'});
        res.write('retry: 1800\n\n');
        streams[seat].add(res);
        res.on('close',()=>{streams[seat].delete(res);if(seat) publish(true);});
        publish(); return;
      }
      if(!seat && path==='/api/examples') return json(res,examples());
      if(!seat && /^\/api\/records\/[0-9a-f-]{36}$/.test(path)) {
        const row=archive.get(path.slice(13));
        check(row,'未找到该记录',404);
        return json(res,JSON.parse(row.data));
      }
    } else if(req.method==='POST') {
      if(!gateway) check((!lanTest&&!req.headers.origin) || req.headers.origin==='http://'+h,'不允许跨端提交',403);
      const action=path.slice(5);
      if(!seat && path==='/api/create') check(false,'请刷新页面，从样品序列进入嗅辨',409);
      check(path.startsWith('/api/') && actions[role].includes(action),'当前端无此权限',403);
      const body=await read(req);
      if(gateway) check(gateway.authorized(req,seat),'请重新登录',401);
      return json(res,commit(seat,action,body));
    }
    check(false,'未找到接口',404);
  }
  async function close() {
    clearInterval(ping);
    watchers.forEach(timer=>clearTimeout(timer));
    for (const group of streams) { for(const res of group) res.end(); group.clear(); }
    await Promise.all(servers.filter(s=>s.listening).map(s=>new Promise(done=>{s.close(done);s.closeAllConnections();})));
    db.close();
  }
  try {
    for(let i=0;i<(gateway?1:7);i++) {
      const listener=(req,res)=>handle(req,res,i).catch(error=>{
        if(!error.status) console.error(error);
        if(!res.headersSent) json(res,{error:error.status?error.message:'服务发生错误，请检查运行日志'},error.status??500);
        else res.end();
      });
      const server=tls?createSecureServer({...tls,minVersion:'TLSv1.2',handshakeTimeout:10000},listener):createServer(listener);
      servers.push(server);
      server.listen(port===0?0:port+i,host);
      await once(server,'listening');
      urls.push((tls?'https://':'http://')+(host==='127.0.0.1'?host:lan)+':'+server.address().port);
    }
  } catch(err) {await close();throw err;}
  return {urls,close};
}

if(import.meta.main) {
  const port=Number(process.env.LAB_PORT??8080);
  check(Number.isInteger(port) && port>0 && port<=65529,'起始端口不正确');
  const single=process.env.LAB_LAN_SINGLE==='1';
  check(!single||(lanTest&&lan!=='127.0.0.1'),'单端口内网模式需启用访问限制并指定内网 IP');
  const app=await start({port,host:process.env.LAB_DOCKER==='1'?'0.0.0.0':lan,dbPath:process.env.LAB_DB,
    gateway:single?createLanGateway(lan,port):null});
  console.log('HJ 1262—2022 | 仅用于 Web 联调，按 Ctrl+C 停止');
  names.forEach((name,i)=>console.log(name+'  '+(single?app.urls[0]+(i?'/seat/'+i+'/':'/admin/'):app.urls[i])));
  let stopping=false;
  async function stop() { if(!stopping) {stopping=true; await app.close();} }
  process.once('SIGTERM',stop); process.once('SIGINT',stop);
}
