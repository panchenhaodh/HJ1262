// Only connects to a local test instance on loopback. No redirects, DNS or proxies.
import {request} from 'node:http';
import {readFileSync} from 'node:fs';
import {buildAccess} from './direct-access.mjs';

const host='hj1262.lab.example:64443';
const base=seat=>seat?'/seat/'+seat+'/':'/admin/';
const requireOk=(ok,what)=>{if(!ok)throw Error(what);};
const read=path=>readFileSync(new URL('../'+path,import.meta.url));

async function get(path,status,options={}){
  const {cookie,data,authority=host}=options;
  const headers={Host:authority,Connection:'close'};
  if(cookie)headers.Cookie=cookie;
  if(data!==undefined){
    headers['Content-Type']='application/x-www-form-urlencoded';
    headers.Origin='http://'+host;
  }
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:64443,method:data===undefined?'GET':'POST',
      headers,path,agent:false,signal:AbortSignal.timeout(6000)},res=>{
      const chunks=[];
      res.on('data',c=>chunks.push(c));
      res.on('error',reject);
      res.on('end',()=>{
        if(res.statusCode!==status)return reject(Error(path+' HTTP '+res.statusCode));
        resolve({body:Buffer.concat(chunks),headers:res.headers});
      });
    });
    req.on('error',reject);
    req.end(data);
  });
}

async function check(){
  const [id,mode,...extra]=process.argv.slice(2);
  requireOk(/^[a-z0-9-]{1,48}$/.test(id||'')&&['offline','pages','sessions'].includes(mode)&&!extra.length,'参数不正确');
  const {codes}=JSON.parse(read('private/http-'+id+'-local.json'));
  const {config,html}=buildAccess(codes);
  const saved=JSON.parse(read('tmp/http-'+id+'-config.json'));
  requireOk(JSON.stringify(config)===JSON.stringify(saved),'本机访问码校验失败');
  requireOk(html===read('private/公网HTTP测试访问卡-'+id+'.html').toString(),'本机访问卡不匹配');
  console.log('本机七个链接、角色码和打包摘要一致');
  if(mode==='offline')return;
  await get('/',404);
  await get('/admin/',403,{authority:'127.0.0.1:64443'});
  for(const i of codes.keys()){
    const {body,headers}=await get(base(i),200);
    requireOk(headers['cache-control']==='no-store' && body.includes('HTTP 明文测试') &&
      body.includes(i?'嗅辨员 · 0'+i+' 号工位':'判定师')&&body.includes('action="./login"'),'登录页不符');
    await get(base(i)+'api/state',401);
  }
  console.log('登录页 7/7，未登录状态请求均为 401，地址限制已核对');
  if(mode==='pages')return;
  for(const [i,code] of codes.entries()){
    const path=base(i);
    const {headers}=await get(path+'login',303,{data:new URLSearchParams({code}).toString()});
    const cookie=headers['set-cookie']?.[0]?.split(';')[0];
    requireOk(cookie?.startsWith('hj1262_'+i+'=')&&headers.location===path,'登录不符');
    try{
      const state=JSON.parse((await get(path+'api/state',200,{cookie})).body);
      if(i)requireOk(state.seat===i&&!state.history&&!state.queue,'工位权限不符');
      else console.log({sequences:state.sequences.length,samples:state.queue.length,history:state.history.length,
        members:state.roster.members.length,hasCurrent:!!state.current});
      await get(base((i+1)%7)+'api/state',401,{cookie});
      for(const name of i?['panel.js','panel.css']:['app.js','roster.js','archive-desk.js','JL074.svg']){
        const resource=await get(path+name,200,{cookie});
        requireOk(resource.body.equals(read('public/'+name)),name+' 文件不符');
      }
      if(i)await get(path+'record-print.js',404,{cookie});
    }finally{
      await get(path+'logout',303,{cookie,data:''});
    }
    await get(path+'api/state',401,{cookie});
  }
  console.log('七端登录、角色隔离、资源文件和退出验证通过。未写入样品、人员、作答或确认。');
}
check().catch(err=>{
  const msg=err.message;
  console.error('核验失败',/^[\u4e00-\u9fff]+$/.test(msg)||/^\/[\w./]+ HTTP \d+$/.test(msg)?msg:err.code||'请检查本地配置和服务');
  process.exitCode=1;
});
