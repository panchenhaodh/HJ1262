import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {request} from 'node:http';
import {startNas} from '../nas.mjs';

// Only the request headers contain the test domain. The client always connects to IPv4 loopback.
const domain='offline-fixture-only.trycloudflare.com';
const origin='https://'+domain;
const fixtures=Array.from({length:7},(_,seat)=>Buffer.alloc(24,seat+1).toString('base64url'));
const sha256=value=>createHash('sha256').update(value).digest('hex');
const hashes=fixtures.map(sha256);
const options={origin,codeHashes:hashes,port:0,dbPath:':memory:'};
const prefix=seat=>seat?'/seat/'+seat+'/':'/admin/';
const form=code=>new URLSearchParams({code});

async function local(t,params={}) {
  const app=await startNas({...options,...params});
  t.after(()=>app.close());
  const url=new URL(app.url);
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.protocol,'http:');
  function send(path,{data,host=domain,proto='https',source=origin,cookie,headers={},method}={}) {
    const fields={Host:host,...headers};
    if(proto!==null) fields['X-Forwarded-Proto']=proto;
    if(cookie) fields.Cookie=cookie;
    let body;
    if(data!==undefined) {
      const isForm=data instanceof URLSearchParams;
      body=isForm?data.toString():JSON.stringify(data);
      fields['Content-Type']=isForm?'application/x-www-form-urlencoded':'application/json';
      if(source!==null) fields.Origin=source;
    }
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:url.port,path,method:method??(body?'POST':'GET'),
        headers:fields,signal:AbortSignal.timeout(4000)},res=>{
        let text='';
        res.setEncoding('utf8');
        res.on('data',value=>text+=value);
        res.on('error',reject);
        res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text}));
      });
      req.on('error',reject);
      req.end(body);
    });
  }
  async function login(seat) {
    const response=await send(prefix(seat)+'login',{data:form(fixtures[seat])});
    assert.equal(response.status,303);
    assert.equal(response.headers.location,prefix(seat));
    const [cookie,...parts]=response.headers['set-cookie'][0].split('; ');
    for(const part of ['HttpOnly','Secure','SameSite=Strict','Path='+prefix(seat)]) assert.ok(parts.includes(part));
    return cookie;
  }
  return {send,login};
}

test('摘要模式严格校验临时站点、七个唯一的十六进制摘要、仅限回环和内存库',async()=>{
  for(const codeHashes of [null,[],Array(7),hashes.slice(0,6),[...hashes,sha256('extra')],
    ...[0,hashes[1],'g'.repeat(64),'0'.repeat(63),'a'.repeat(65),hashes[0].toUpperCase()].map(x=>hashes.with(0,x))]) {
    await assert.rejects(startNas({...options,codeHashes}),error=>!error.message.includes(hashes[1]));
  }
  for(const invalid of [{codes:fixtures},{host:'0.0.0.0'},{host:'localhost'},{dbPath:'unused.sqlite'},{tls:{}},{port:'18080'}]) {
    await assert.rejects(startNas({...options,...invalid}));
  }
  for(const invalid of ['http://'+domain,'https://trycloudflare.com','https://extra.'+domain,
    'https://-invalid.trycloudflare.com','https://*.trycloudflare.com',origin+':443',origin+'/',
    origin+'.example',origin+'?to=localhost',origin+'@localhost']) {
    await assert.rejects(startNas({...options,origin:invalid}));
  }
});

test('仅接受精确的 Host 与 HTTPS 转发标识，拒绝其他目标、路径和写入来源',async t=>{
  const {send}=await local(t);
  assert.equal((await send('/admin/')).status,200);
  for(const host of [domain+':443',domain.toUpperCase(),domain+'.example','localhost','127.0.0.1']) {
    const result=await send('/admin/',{host,headers:{'X-Forwarded-Host':domain}});
    assert.equal(result.status,403);
  }
  for(const proto of [null,'http','HTTPS','https, http',['https','https']]) {
    assert.equal((await send('/seat/1/',{proto})).status,403);
  }
  for(const path of ['/','/api/state','/seat/0/','/seat/7/','/seat/1/../admin/','/admin/%2e%2e/',
    '//localhost/','http://localhost/admin/','/admin//localhost/','/admin/../private/']) {
    assert.equal((await send(path)).status,404);
  }
  assert.equal((await send('/admin/',{method:'PUT'})).status,405);
  for(const source of [null,'http://'+domain,'https://another.trycloudflare.com',origin+':443']) {
    assert.equal((await send('/admin/login',{data:form(fixtures[0]),source})).status,403);
  }
});

test('打印脚本及三份原始记录模板仅判定师可取，工位保留本人核对确认',async t=>{
  const {send,login}=await local(t);
  const resources=['record-print.js','record-desk.js','result-layout.js','JL071.svg','JL072.svg','JL074.svg','roster.js','roster.css'];
  const admin=await login(0);
  for(const file of resources) {
    const asset=await send(prefix(0)+file,{cookie:admin});
    assert.equal(asset.status,200,file);
    assert.match(asset.headers['content-type'],file.endsWith('.js')?/javascript/:file.endsWith('.css')?/text\/css/:/image\/svg\+xml/);
  }
  for(let seat=1;seat<=6;seat++) {
    const cookie=await login(seat);
    const base=prefix(seat);
    for(const file of [...resources,'archive-desk.js'])
      assert.equal((await send(base+file,{cookie})).status,404,base+file);
    assert.equal((await send('/admin/JL074.svg',{cookie})).status,401);
    const panel=await send(base,{cookie});
    const script=await send(base+'panel.js',{cookie});
    assert.equal(panel.status,200);
    assert.equal(script.status,200);
    assert.match(panel.text,/id="confirmPersonal"/);
    assert.match(panel.text,/id="personalHint"/);
    assert.match(panel.text,/<select id="personalName"/);
    assert.match(panel.text,/<input id="personalCode"[^>]*readonly/);
    assert.match(script.text,/memberId/);
    assert.match(script.text,/request\('confirm'/);
    assert.doesNotMatch(panel.text+script.text,/printPersonal|record-print|recordPrint|打印/);
  }
});

test('仅使用访问码原文登录，七个独立角色可轮询，不允许事件流或越权提交',async t=>{
  const {send,login}=await local(t,{dbPath:undefined});
  for(const wrong of [fixtures[1],hashes[0]]) {
    assert.equal((await send('/admin/login',{data:form(wrong)})).status,401);
  }
  const cookies=[];
  for(const seat of fixtures.keys()) {
    const base=prefix(seat);
    assert.equal((await send(base+'api/state')).status,401);
    const cookie=await login(seat);
    cookies.push(cookie);
    const response=await send(base+'api/state',{cookie});
    assert.equal(response.status,200);
    const state=JSON.parse(response.text);
    if(seat) assert.equal(state.seat,seat);
    else assert.deepEqual(state.history,[]);
    assert.equal((await send(base+'api/events',{cookie})).status,404);
    assert.equal((await send(prefix((seat+1)%7)+'api/state',{cookie})).status,401);
  }
  const data={op:'createSequence',name:'临时测试'};
  assert.equal((await send('/seat/1/api/queue',{cookie:cookies[1],data})).status,403);
  assert.equal((await send('/admin/api/vote',{cookie:cookies[0],data:{}})).status,403);
  assert.equal((await send('/admin/api/queue',{cookie:cookies[0],data,source:null})).status,403);
  assert.equal((await send('/admin/api/queue',{cookie:cookies[0],data})).status,200);
  const other=await local(t);
  const fresh=await other.send('/admin/api/state',{cookie:await other.login(0)});
  assert.deepEqual(JSON.parse(fresh.text).sequences,[]);
  assert.equal((await send('/admin/logout',{cookie:cookies[0],data:{}})).status,303);
  assert.equal((await send('/admin/api/state',{cookie:cookies[0]})).status,401);
});
