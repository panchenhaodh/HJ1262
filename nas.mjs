import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {start} from './server.mjs';
import {check} from './lib/experiment.mjs';
import {makeAuth,makeHashAuth,makeHttpSimulationAuth} from './lib/nas-auth.mjs';
import {createPrivateKey,X509Certificate} from 'node:crypto';

export function siteOrigin(value){
  const site=new URL(value);
  check(site.protocol==='https:' && site.origin===value && site.hostname.includes('.') &&
    !site.hostname.endsWith('.') && !site.hostname.includes('*'),'请指定独立 HTTPS 站点，例如 https://hj1262.example.com（末尾不带斜杠）');
  return site;
}

function redirect(res,path) {
  res.writeHead(303,{Location:path});
  res.end();
}

function signIn(res,seat,failed=false,httpSimulation=false){
  const title=seat?'嗅辨员 · 0'+seat+' 号工位':'判定师';
  res.writeHead(failed?401:200,{'Content-Type':'text/html;charset=utf-8'});
  res.end(`<!doctype html><html lang="zh-CN">
    <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}登录 · 嗅辨实验室</title>
    <style>
    *{box-sizing:border-box}body{margin:0;background:#f2f6f4;color:#163b34;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif;min-height:100vh;display:grid;place-items:center}
    main{width:min(440px,94vw);overflow:hidden;background:white;border:1px solid #d9e6e0;border-radius:18px;box-shadow:0 14px 50px #124a3809}
    header{padding:27px 30px 20px;color:white;background:linear-gradient(120deg,#143c37,#007c70)}
    small{letter-spacing:1px;color:#caf4ed}h1{font-size:24px;margin:8px 0 0}
    form{padding:24px 30px 26px}label{font-weight:600}input,button{display:block;width:100%;border:1px solid #cddfd8;border-radius:9px;padding:12px 14px;margin:9px 0 17px;font:inherit;font-size:16px}
    button{cursor:pointer;background:#007c70;color:white;border:none;font-weight:600}
    p{font-size:13px;margin:0;color:#5e756e}p[role]{color:#a72b1c;margin:0 0 12px}
    @media(max-height:470px){header,form{padding:12px 18px}h1{font-size:18px}input,button{padding:7px 10px;margin:6px 0}small{font-size:11px}}
    </style></head>
    <body><main><header><small>嗅辨实验室　·　HJ 1262</small><h1>${title}</h1></header>
    <form method="post" action="./login">
    ${httpSimulation?'<p role="note">HTTP 明文测试，仅用虚构人员和模拟样品。请勿输入真实密码或实验数据。</p>':''}
    <label>${seat?'工位':'判定师'}访问码<input name="code" autocomplete="${httpSimulation?'off':'current-password'}" type="password" maxlength="128" required></label>
    ${failed?'<p role="alert">访问码不正确或尝试次数过多，请核对后稍候再试。</p>':''}
    <button type="submit">${seat?'进入工位':'进入样品序列'}</button><p>模拟联调专用，请勿输入群晖账户密码。</p></form></main></body></html>`);
}

async function readCode(req){
  check(req.headers['content-type']?.split(';')[0].trim()==='application/x-www-form-urlencoded','请通过登录页操作',415);
  const chunks=[];
  let size=0;
  for await(const chunk of req){
    size+=chunk.length;
    check(size<=1024,'登录信息过长',413);
    chunks.push(chunk);
  }
  const codes=new URLSearchParams(Buffer.concat(chunks).toString('utf8')).getAll('code');
  return codes.length===1?codes[0]:null;
}

// This gateway is only used by the dedicated, separate HTTP test process.
// startNas still requires an HTTPS origin and secure cookies in every mode.
export function directTestGateway(codeHashes){
  return createGateway(new URL('http://hj1262.lab.example:64443'),makeHttpSimulationAuth(codeHashes),'direct-test');
}

function createGateway(site,auth,mode){
  const temporary=mode==='tunnel';
  const httpSimulation=mode==='direct-test';
  async function enter(req,res,path){
    if(temporary||httpSimulation){
      const exact=(key,value)=>req.headersDistinct[key]?.length===1 && req.headersDistinct[key][0]===value;
      check(exact('host',site.host),'测试站点域名或端口不匹配',403);
      if(temporary)check(req.socket.remoteAddress==='127.0.0.1' &&
        exact('x-forwarded-proto','https'),'临时站点来源不匹配',403);
      if(httpSimulation)res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
      check(req.method==='GET'||req.method==='POST','不支持该请求方式',405);
      check(/^\/(admin|seat\/[1-6])(?:\/|$)/.test(path) &&
        !/(?:[%\\]|\/\/|\/\.{1,2}(?:\/|$))/.test(path),'入口不存在',404);
    }else{
      const host=req.headers.host?.toLowerCase();
      check(host===site.host || (!site.port&&host===site.hostname+':443'),'域名不匹配，请核对反向代理的 Host',403);
    }
    if(req.method==='POST') check(req.headers.origin===site.origin,'请勿跨站提交',403);
    if(path==='/' && req.method==='GET') return redirect(res,'/admin/');
    if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
    const match=/^\/(admin|seat\/([1-6]))(\/.*)?$/.exec(path);
    check(match,'请使用正确的判定师或工位入口',404);
    const seat=Number(match[2]??0),base='/'+match[1]+'/';
    if(!match[3] && req.method==='GET') return redirect(res,base);
    const part=match[3]??'';
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; "+
      (seat?"frame-ancestors 'self'; frame-src 'none'":"frame-ancestors 'none'; frame-src 'self'"));
    if(part==='/login' && req.method==='POST'){
      const code=await readCode(req);
      if(!auth.login(req,res,seat,code)) return signIn(res,seat,true,httpSimulation);
      return redirect(res,base);
    }
    if(part==='/logout' && req.method==='POST'){
      auth.logout(req,res,seat);
      return redirect(res,base);
    }
    if(!auth.authorized(req,seat)){
      if(part==='/' && req.method==='GET') return signIn(res,seat,false,httpSimulation);
      check(false,'请先登录对应工位或判定师端',401);
    }
    check(!(temporary||httpSimulation)||part!=='/api/events','未找到接口',404);
    return {seat,path:part};
  }
  return {enter,authorized:auth.authorized};
}

function validateTls(site,tls){
  const leaf=new X509Certificate(tls.cert);
  check(leaf.checkHost(site.hostname,{subject:'never'}),'证书的 DNS 名称不匹配');
  check(Date.now()>=Date.parse(leaf.validFrom)&&Date.now()<Date.parse(leaf.validTo),'证书不在有效期内');
  check(leaf.checkPrivateKey(createPrivateKey(tls.key)),'证书和私钥不匹配');
  return {cert:tls.cert,key:tls.key};
}

// Default to HTTP behind a same-host proxy. A separate deployment can terminate TLS directly.
export async function startNas({origin,codes,codeHashes,host='127.0.0.1',port=18080,dbPath,tls=null}){
  if(codeHashes!==undefined){
    check(codes===undefined,'访问码与访问码摘要不能同时使用');
    check(typeof origin==='string' && /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com$/.test(origin),
      '临时站点需要一个明确的 HTTPS 临时子域名');
    check(host==='127.0.0.1' && Number.isInteger(port) && port>=0 && port<=65535 &&
      (dbPath===undefined||dbPath===':memory:') && tls===null,'临时站点仅支持回环 HTTP 监听和内存数据库');
    dbPath=':memory:';
  }
  const site=siteOrigin(origin);
  const gateway=codeHashes===undefined?createGateway(site,makeAuth(codes),'https'):createGateway(site,makeHashAuth(codeHashes),'tunnel');
  const app=await start({port,host,dbPath,gateway,tls:tls===null?null:validateTls(site,tls)});
  return {url:app.urls[0],close:app.close};
}

if(import.meta.main){
  const settings=process.env.LAB_CONFIG||fileURLToPath(new URL('./private/access.json',import.meta.url));
  let config;
  try{config=JSON.parse(readFileSync(settings,'utf8').replace(/^\uFEFF/,''));}
  catch{throw new Error('请先配置私有访问文件，检查 LAB_CONFIG 及读取权限。');}
  const remote=process.argv.includes('--https');
  const expected=process.env.LAB_PUBLIC_ORIGIN;
  check(!expected || (remote && expected===config.origin),'外部站点不符或缺少 --https，已停止启动');
  if(remote) check(expected,'独立 HTTPS 需要 LAB_PUBLIC_ORIGIN');
  const tls=remote?{cert:readFileSync('/run/hj-tls/fullchain.pem'),key:readFileSync('/run/hj-tls/privkey.pem')}:null;
  const app=await startNas({origin:config.origin,codes:config.codes,host:process.env.LAB_DOCKER==='1'?'0.0.0.0':'127.0.0.1',
    dbPath:process.env.LAB_DB,port:remote?18443:18080,tls});
  console.log(remote?'HJ 1262 · HTTPS 独立联调 · 18443':'HJ 1262 群晖联调版 · 18080 · 仅供同机 HTTPS 反向代理');
  let stopping=false;
  const stop=async()=>{if(!stopping){stopping=true;await app.close();}};
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
}
