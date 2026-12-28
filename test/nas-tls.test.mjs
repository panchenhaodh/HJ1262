import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,unlinkSync,rmdirSync,existsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:https';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startNas} from '../nas.mjs';

const codes=Array.from({length:7},()=>randomBytes(18).toString('base64url'));
const hostname='hj1262.lab.example';
const host=hostname+':64443',origin='https://'+host;

test('远程服务在 TLS 配置缺失时不降级到明文端口',async()=>{
  await assert.rejects(startNas({origin,port:0,codes,dbPath:':memory:',tls:{}}));
  await assert.rejects(startNas({origin:'http://'+host,port:0,codes,dbPath:':memory:'}));
});

test('隔离 HTTPS 入口使用可信测试证书握手、鉴权与六工位提交，拒绝域名不符',async t=>{
  const ssl=process.env.LAB_TEST_OPENSSL||'openssl';
  const available=spawnSync(ssl,['version'],{windowsHide:true});
  if(!process.env.LAB_TEST_OPENSSL && available.error?.code==='ENOENT'){
    t.skip('可设置 LAB_TEST_OPENSSL 指向 OpenSSL 以运行端到端 TLS 测试');return;
  }
  assert.equal(available.status,0,'OpenSSL 无法执行');
  const dir=mkdtempSync(join(tmpdir(),'hj-local-https-'));
  t.after(()=>{
    for(const name of ['key.pem','cert.pem']) if(existsSync(join(dir,name)))unlinkSync(join(dir,name));
    rmdirSync(dir);
  });
  const gen=spawnSync(ssl,['req','-new','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
    '-nodes','-days','1','-subj','/CN='+hostname,'-addext','subjectAltName=DNS:'+hostname,
    '-keyout','key.pem','-out','cert.pem'],{cwd:dir,windowsHide:true,encoding:'utf8'});
  assert.equal(gen.status,0,'生成临时测试证书失败');
  const tls={key:readFileSync(join(dir,'key.pem')),cert:readFileSync(join(dir,'cert.pem'))};
  const options={origin,codes,dbPath:':memory:',port:0,tls};
  await assert.rejects(startNas({...options,origin:'https://other.lab.example:64443'}),/DNS/);
  const app=await startNas(options);
  t.after(()=>app.close());
  assert.ok(app.url.startsWith('https://127.0.0.1:'));
  const cookies=[];
  const path=i=>i?'/seat/'+i+'/':'/admin/';
  async function send(i,uri,payload,status=200){
    const headers={Host:host};
    if(cookies[i]) headers.Cookie=cookies[i];
    const form=uri==='login'||uri==='logout';
    const body=payload===undefined?'':form?new URLSearchParams(payload).toString():JSON.stringify(payload);
    if(payload!==undefined){
      headers.Origin=origin;
      headers['content-type']=form?'application/x-www-form-urlencoded':'application/json';
      headers['content-length']=Buffer.byteLength(body);
    }
    return new Promise((resolve,reject)=>{
      const q=request(app.url+path(i)+uri,{headers,ca:tls.cert,servername:hostname,agent:false,
        method:payload===undefined?'GET':'POST',signal:AbortSignal.timeout(6000)},res=>{
        let data='';
        res.setEncoding('utf8');
        res.on('data',chunk=>{data+=chunk;});
        res.on('error',reject);
        res.on('end',()=>{
          try{
            assert.equal(res.statusCode,status);
            if(uri==='login'){
              const cookie=res.headers['set-cookie'][0];
              assert.match(cookie,/;\s*Secure/);
              cookies[i]=cookie.split(';')[0];
              assert.equal(res.headers.location,path(i));
            }
            resolve(data?JSON.parse(data):null);
          }catch(error){reject(error);}
        });
      });
      q.on('error',reject);q.end(body);
    });
  }
  const seats=[1,2,3,4,5,6];
  await Promise.all([0,...seats].map(i=>send(i,'login',{code:codes[i]},303)));
  const queue=payload=>send(0,'api/queue',payload);
  const sequenceId=(await queue({op:'createSequence',name:'TLS 联调'})).sequences[0].id;
  const id=(await queue({op:'add',sequenceId,items:[{sample:'TLS-001',initial:10,type:'ambient'}]})).queue[0].id;
  await queue({op:'start',sequenceId,id});
  await send(0,'api/open',{});
  await Promise.all(seats.map(async i=>{
    const {taskId}=await send(i,'api/state');
    await send(i,'api/vote',{taskId,choice:'A',confidence:'guess'});
  }));
  const {current}=await send(0,'api/state');
  assert.equal(current.round,2);
  assert.equal(current.steps[0].tasks.filter(t=>t.choice).length,6);
  await send(0,'logout',{},303);
  await send(0,'api/state',undefined,401);
});
