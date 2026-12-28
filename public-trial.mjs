// Dedicated, expiring test process. No LAN database, shared folder or published Docker port.
import {readFileSync,writeFileSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {rootCertificates} from 'node:tls';
import {createInterface} from 'node:readline';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startNas} from './nas.mjs';

const day=24*60*60*1000;
export function trialConfig(raw,now=Date.now()){
  if(!raw||Object.keys(raw).sort().join(',')!=='codeHashes,expiresAt'||
     !Number.isSafeInteger(raw.expiresAt)||raw.expiresAt<=now||raw.expiresAt>now+day||
     !Array.isArray(raw.codeHashes)||new Set(raw.codeHashes).size!==7||raw.codeHashes.length!==7||
     !raw.codeHashes.every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)))throw Error('TRIAL_INVALID_OR_EXPIRED');
  return raw;
}
export function readTrialOrigin(line){
  // Only the URL issued by the quick tunnel may become the Host allowlist.
  return line.match(/(?:^|[|\s])(https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com)\/?(?=\s|\||$)/)?.[1];
}

async function main(){
  const {codeHashes,expiresAt}=trialConfig(JSON.parse(readFileSync(new URL('./trial-config.json',import.meta.url),'utf8')));
  const dir=mkdtempSync(join(tmpdir(),'hj1262-test-'));
  const ca=join(dir,'roots.pem');
  writeFileSync(ca,rootCertificates.join('\n')+'\n',{flag:'wx',mode:0o600});
  const port=18970;
  let app,origin,ending=false,linked=false,registered=false;
  const tunnel=spawn('/app/cloudflared',[
    'tunnel','--no-autoupdate','--protocol','http2','--edge-ip-version','4',
    '--metrics','127.0.0.1:18971','--url','http://127.0.0.1:'+port
  ],{stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/local/bin:/usr/bin:/bin',HOME:dir,SSL_CERT_FILE:ca}});
  const deadline=setTimeout(()=>stop('TRIAL_EXPIRED',0),Math.max(1,expiresAt-Date.now()));
  const wait=setTimeout(()=>stop('TRIAL_NOT_CONNECTED',1),100000);
  async function stop(message,code){
    if(ending)return;
    ending=true;
    console.log(message);
    clearTimeout(wait);
    clearTimeout(deadline);
    process.exitCode=code;
    tunnel.kill('SIGTERM');
    const force=setTimeout(()=>tunnel.kill('SIGKILL'),4500);
    force.unref();
    if(app)await app.close();
    try{unlinkSync(ca);rmdirSync(dir);}catch{}
  }
  process.once('SIGTERM',()=>stop('TRIAL_STOPPED',0));
  process.once('SIGINT',()=>stop('TRIAL_STOPPED',0));
  tunnel.once('error',()=>stop('CONNECTOR_ERROR',1));
  tunnel.once('exit',()=>stop('CONNECTOR_EXIT',1));
  function ready(){
    if(!app||!linked||ending||registered)return;
    clearTimeout(wait);
    registered=true;
    console.log('TRIAL_READY '+origin+'/admin/');
    console.log('TRIAL_EXPIRES '+new Date(expiresAt).toISOString());
  }
  // Only record the public URL and non-sensitive health information.
  async function onLine(line){
    if(ending)return;
    const issued=readTrialOrigin(line);
    if(issued && !origin){
      origin=issued;
      app=await startNas({origin,codeHashes,host:'127.0.0.1',port,dbPath:':memory:'});
      if(ending)return app.close();
      ready();
    }
    if(/Registered tunnel connection/i.test(line)){linked=true;ready();}
    if(/no such host|lookup .*:53|DNS query failed/i.test(line))console.warn('CONNECTOR_DNS');
    else if(/certificate signed|x509:|tls handshake/i.test(line))console.warn('CONNECTOR_TLS');
    else if(/connection refused|i\/o timeout|context deadline exceeded/i.test(line))console.warn('CONNECTOR_UNREACHABLE');
    else if(/failed to request quick tunnel|rate limit/i.test(line))console.warn('CONNECTOR_REGISTRATION_FAILED');
    else if(/\bERR\b|level=error/i.test(line))console.warn('CONNECTOR_NETWORK_ERROR');
  }
  for(const input of [tunnel.stdout,tunnel.stderr]){
    createInterface({input}).on('line',line=>onLine(line).catch(()=>stop('TRIAL_INIT_ERROR',1)));
  }
}
if(import.meta.main)await main().catch(()=>{console.error('TRIAL_CONFIGURATION_ERROR');process.exitCode=1;});
