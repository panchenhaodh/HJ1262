// Generate unrelated role credentials offline. Only their SHA-256 digests enter the image.
import {randomBytes,createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {trialConfig} from '../public-trial.mjs';

const base=fileURLToPath(new URL('../',import.meta.url));
const configPath=resolve(base,'tmp/trial-config.json');
const privatePath=resolve(base,'private/trial-local.json');
const sha=code=>createHash('sha256').update(code).digest('hex');
if(process.argv[2]==='create'){
  const codes=Array.from({length:7},()=>randomBytes(24).toString('base64url'));
  const bundle=trialConfig({codeHashes:codes.map(sha),expiresAt:Date.now()+86400000});
  mkdirSync(resolve(base,'private'),{recursive:true,mode:0o700});
  mkdirSync(resolve(base,'tmp'),{recursive:true});
  writeFileSync(privatePath,JSON.stringify({codes,expiresAt:bundle.expiresAt}),{flag:'wx',mode:0o600});
  writeFileSync(configPath,JSON.stringify(bundle),{flag:'wx',mode:0o600});
  console.log('Seven separate access codes created. Expires at',new Date(bundle.expiresAt).toISOString());
}else if(process.argv[2]==='sheet'){
  const origin=process.argv[3];
  if(!/^https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com$/.test(origin))throw Error('Invalid tunnel origin');
  const {codes,expiresAt}=JSON.parse(readFileSync(privatePath,'utf8'));
  const bundle=trialConfig(JSON.parse(readFileSync(configPath,'utf8')));
  if(expiresAt!==bundle.expiresAt||codes.length!==7||codes.some((c,i)=>!/^[A-Za-z0-9_-]{32}$/.test(c)||sha(c)!==bundle.codeHashes[i]))throw Error('Credentials mismatch');
  const expiry=new Date(expiresAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
  const rows=codes.map((code,i)=>{
    const label=i?'嗅辨员 0'+i:'判定师';
    const link=origin+(i?'/seat/'+i+'/':'/admin/');
    return '<tr><th><a href="'+link+'" target="_blank" rel="noopener noreferrer">'+label+' ↗</a></th><td><code>'+code+'</code></td></tr>';
  }).join('');
  const file=resolve(base,'private/公网测试访问卡.html');
  const html='<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta name="referrer" content="no-referrer"><title>嗅辨实验室 · 临时测试访问卡</title><style>body{max-width:790px;margin:6vh auto;padding:0 20px;color:#173a35;font:16px/1.7 "Microsoft YaHei",sans-serif}h1{font-size:25px}a{color:#006c59}table{width:100%;border-collapse:collapse;text-align:left}td,th{padding:14px;border-bottom:1px solid #bed3cc}th{white-space:nowrap}code{user-select:all;font:16px/1.6 Consolas,monospace;overflow-wrap:anywhere}small{color:#54726d}b{color:#864411}</style>'+
    '<main><h1>嗅辨实验室 · 公网模拟测试</h1><b>仅供管理人保存。请分发各自的入口和访问码，勿转发整张卡。</b>'+
    '<p>点击角色进入，复制右侧访问码登录。截止时间为北京时间 '+expiry+'，关闭容器会提前结束，测试数据随进程退出而清空。</p>'+
    '<table><tr><th>测试入口</th><th>独立访问码</th></tr>'+rows+'</table>'+
    '<p><small>服务地址 '+origin+'<br>仅用模拟数据和虚构人员。请勿输入实际身份信息或其他系统密码。</small></p></main></html>';
  writeFileSync(file,html,{mode:0o600});
  console.log(file);
}else throw Error('create | sheet <origin>');
