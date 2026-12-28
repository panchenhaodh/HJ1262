import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {start} from '../server.mjs';
import {directTestGateway, startNas} from '../nas.mjs';

const host='hj1262.lab.example:64443',origin='http://'+host;
const codes=Array.from({length:7},()=>randomBytes(24).toString('base64url'));
const hashes=codes.map(c=>createHash('sha256').update(c).digest('hex'));
const base=i=>i?'/seat/'+i+'/':'/admin/';
const login=code=>new URLSearchParams({code});
test('HTTP 直连测试仅接受独立的七份摘要，原 HTTPS 服务不得降级',async()=>{
  for(const bad of [undefined, codes, hashes.slice(1), hashes.with(1,hashes[0])])
    assert.throws(()=>directTestGateway(bad));
  await assert.rejects(startNas({origin,codes,dbPath:':memory:',port:0}));
});
test('HTTP 直连测试校验站点、角色、空库、六工位提交和退出',async t=>{
  const app=await start({port:0,dbPath:':memory:',gateway:directTestGateway(hashes)});
  t.after(()=>app.close());
  assert.equal(app.urls.length,1);
  const call=(path,status=200,{cookie,data,authority=host,source=origin}={})=>new Promise((resolve,reject)=>{
    const headers={Host:authority};
    if(cookie)headers.Cookie=cookie;
    let body;
    if(data){
      const form=data instanceof URLSearchParams;
      headers['Content-Type']=form?'application/x-www-form-urlencoded':'application/json';
      if(source)headers.Origin=source;
      body=form?data.toString():JSON.stringify(data);
    }
    const req=request(app.urls[0]+path,{headers,method:body?'POST':'GET',signal:AbortSignal.timeout(3500)},res=>{
      let text='';
      res.setEncoding('utf8');
      res.on('data',s=>{text+=s;});
      res.on('error',reject);
      res.on('end',()=>{
        try{
          assert.equal(res.statusCode,status,path);
          resolve({text,headers:res.headers});
        }catch(e){reject(e);}
      });
    });
    req.on('error',reject);req.end(body);
  });
  for(const authority of ['other.lab.example:64443','hj1262.lab.example','192.168.42.23:64443','hj1262.lab.example:65000'])
    await call(base(0),403,{authority});
  for(const source of [null,'https://'+host,'http://other.lab.example:65000'])
    await call(base(0)+'login',403,{data:login(codes[0]),source});
  await call('/',404);
  await call('/admin/login',401,{data:login(codes[1])});
  await call('/admin/login',401,{data:login(hashes[0])});
  const cookies=[];
  const api=async(i,path='state',data)=>JSON.parse((await call(base(i)+'api/'+path,200,{cookie:cookies[i],data})).text);
  for(const i of codes.keys()){
    const {text}=await call(base(i));
    assert.match(text,/HTTP 明文测试/);
    assert.doesNotMatch(text,/current-password/);
    await call(base(i)+'api/state',401);
    const {headers}=await call(base(i)+'login',303,{data:login(codes[i])});
    const [cookie,...flags]=headers['set-cookie'][0].split('; ');
    assert.ok(flags.includes('Path='+base(i))&&flags.includes('HttpOnly')&&flags.includes('SameSite=Strict'));
    assert.ok(!flags.includes('Secure')&&!cookie.startsWith('__Secure-'));
    cookies[i]=cookie;
    await call(base((i+1)%7)+'api/state',401,{cookie});
    await call(base(i)+'api/events',404,{cookie});
    if(i)assert.equal((await api(i)).seat,i);
  }
  const before=await api(0);
  assert.equal(before.current,null);
  for(const a of [before.history,before.queue,before.sequences,before.roster.members])assert.deepEqual(a,[]);
  await call(base(1)+'api/roster',403,{cookie:cookies[1],data:{}});
  const sequenceId=(await api(0,'queue',{op:'createSequence',name:'HTTP 模拟'})).sequences[0].id;
  const id=(await api(0,'queue',{op:'add',sequenceId,items:[{sample:'HTTP-001',type:'ambient',initial:10}]})).queue[0].id;
  await api(0,'queue',{op:'start',sequenceId,id});
  await api(0,'open',{});
  await Promise.all([1,2,3,4,5,6].map(async i=>{
    const {taskId}=await api(i);
    await api(i,'vote',{taskId,choice:'A',confidence:'guess'});
  }));
  assert.equal((await api(0)).current.steps[0].tasks.filter(task=>task.choice).length,6);
  for(const [i,cookie] of cookies.entries()){
    await call(base(i)+'logout',303,{cookie,data:{}});
    await call(base(i)+'api/state',401,{cookie});
  }
});
