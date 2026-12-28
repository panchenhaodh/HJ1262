import {createHash,randomBytes} from 'node:crypto';
import {closeSync,mkdirSync,openSync,unlinkSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const origin='http://hj1262.lab.example:64443';
const hash=value=>createHash('sha256').update(value,'utf8');

// 复制按钮只通过目标元素的 ID 找到选区，脚本内容与实际访问码无关。
const copyScript=`
document.addEventListener('click',async event=>{
  const button=event.target.closest('button[data-copy]');
  if(!button)return;
  const field=document.getElementById(button.dataset.copy);
  field.focus();
  field.select();
  let copied=false;
  try{
    await navigator.clipboard.writeText(field.value);
    copied=true;
  }catch{
    try{copied=document.execCommand('copy');}catch{}
  }
  document.getElementById('notice').textContent=copied?
    '已复制'+field.getAttribute('aria-label'):'已选中，请按 Ctrl+C 或长按选区复制。';
});`;

function card(codes){
  const entries=codes.map((code,index)=>{
    const label=index?'嗅辨员 '+String(index).padStart(2,'0'):'判定师';
    const url=origin+(index?'/seat/'+index+'/':'/admin/');
    const field=(id,kind,value)=>`<div class="field">
      <input id="${id}${index}" readonly autocomplete="off" spellcheck="false" aria-label="${label}的${kind}" value="${value}">
      <button type="button" data-copy="${id}${index}" aria-label="复制${label}的${kind}">复制${kind}</button>
    </div>`;
    return `<section><a href="${url}" target="_blank" rel="noopener noreferrer">${label} ↗</a>
      ${field('url','链接',url)}${field('code','测试码',code)}</section>`;
  }).join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';script-src 'sha256-${hash(copyScript).digest('base64')}';base-uri 'none';form-action 'none'">
<title>嗅辨实验室 · 公网 HTTP 测试访问卡</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f4f6f5;color:#142e2a;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}
main{max-width:1160px;margin:auto;padding:32px 24px}
h1{font-size:24px;margin:0 0 16px}
aside{border:1px solid #edd4aa;background:#fffaed;color:#76410c;padding:14px 18px;border-radius:12px}
aside strong{display:block;font-size:16px}
p{color:#536d68;margin:20px 0 10px}
article{border:1px solid #dde6e3;background:white;border-radius:14px}
section{display:grid;grid-template-columns:100px 1.13fr 1fr;align-items:center;gap:18px;padding:16px 18px}
section+section{border-top:1px solid #e6ecea}
a,button{color:#00695f;font-weight:600}
a{text-decoration:none}
a:hover{text-decoration:underline}
.field{display:flex;min-width:0;gap:7px}
input{width:100%;min-width:0;font:13px/1.5 Consolas,monospace;color:#253f3a;background:#f5f8f7;border:1px solid #dce4e1;border-radius:7px;padding:9px}
button{border:none;background:#e4f4ef;padding:0 11px;border-radius:7px;white-space:nowrap;cursor:pointer;font-size:13px}
button:hover{background:#d1ece5}
:focus-visible{outline:2px solid #008777;outline-offset:2px}
#notice{position:sticky;bottom:14px;margin:14px auto;width:fit-content;border-radius:10px;background:#183c35;color:white;padding:8px 15px}
#notice:empty{display:none}
@media(max-width:1050px){main{max-width:680px;padding:22px 14px}section{grid-template-columns:minmax(0,1fr);gap:8px;padding:14px}}
</style>
</head>
<body><main><h1>公网 HTTP 测试访问卡</h1>
<aside><strong>HTTP 明文传输，仅限虚构数据，禁止使用真实口令。</strong>
访问码和测试内容可能被他人读取。请勿填写真实姓名或样品信息。此卡仅供管理人保存在本机，切勿分发整张访问卡。</aside>
<p>点击角色名称可打开对应入口。请只向每位测试人员单独提供其角色的链接和测试码。</p>
<article>${entries}</article><div id="notice" role="status"></div>
</main><script>${copyScript}</script></body></html>\n`;
}

export function buildAccess(codes=Array.from({length:7},()=>randomBytes(24).toString('base64url'))){
  if(!Array.isArray(codes)||codes.length!==7||new Set(codes).size!==7||
     codes.some(value=>typeof value!=='string'||!/^[A-Za-z0-9_-]{32}$/.test(value)))
    throw Error('需要七个不同的测试码');
  return {
    local:{codes:[...codes]},
    config:{codeHashes:codes.map(value=>hash(value).digest('hex'))},
    html:card(codes)
  };
}

// Windows 忽略 POSIX 的 0600。空文件仍由本进程持有，先限制 ACL 再写入任何内容。
function ownerOnly(paths){
  if(process.platform!=='win32')return;
  const script=`
    $ErrorActionPreference='Stop'
    $user=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
    foreach($file in (ConvertFrom-Json -InputObject $env:HJ_ACCESS_PATHS)){
      # SetAccessControl clears change tracking on the supplied object.
      $acl=[System.Security.AccessControl.FileSecurity]::new()
      $acl.SetOwner($user)
      $acl.SetAccessRuleProtection($true,$false)
      $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($user,'FullControl','Allow'))
      [System.IO.File]::SetAccessControl($file,$acl)
      $saved=[System.IO.File]::GetAccessControl($file)
      $rules=$saved.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])
      if(!$saved.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $user.Value){throw 'ACL'}
    }`;
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const result=spawnSync(ps,['-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true,stdio:'ignore',env:{...process.env,HJ_ACCESS_PATHS:JSON.stringify(paths)}
  });
  if(result.status!==0)throw Error('无法限制文件的读取权限');
}

function create(id){
  const paths=[
    join(root,'private','http-'+id+'-local.json'),
    join(root,'tmp','http-'+id+'-config.json'),
    join(root,'private','公网HTTP测试访问卡-'+id+'.html')
  ];
  for(const dir of ['private','tmp'])mkdirSync(join(root,dir),{recursive:true,mode:0o700});
  const files=[];
  let complete=false;
  try{
    for(const path of paths)files.push({path,fd:openSync(path,'wx',0o600)});
    ownerOnly(paths);
    const {local,config,html}=buildAccess();
    writeFileSync(files[0].fd,JSON.stringify(local)+'\n');
    writeFileSync(files[1].fd,JSON.stringify(config)+'\n');
    writeFileSync(files[2].fd,html);
    complete=true;
  }finally{
    for(const {path,fd} of files){
      closeSync(fd);
      if(!complete)unlinkSync(path);
    }
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [command,id,...extra]=process.argv.slice(2);
  if(command!=='create'||!id||/[^a-z0-9-]/.test(id)||extra.length){
    console.error('用法为 node tools/direct-access.mjs create <id>，id 仅允许小写英文字母、数字和短横线。');
    process.exitCode=1;
  }else{
    try{
      create(id);
      console.log('本机访问卡已生成。private 目录内的文件仅供管理人留存，服务端只需 tmp 中的校验配置。');
    }catch(err){
      console.error(err.code==='EEXIST'?'该编号已有文件，请改用其他编号。':'生成失败，请检查文件权限及可用空间。');
      process.exitCode=1;
    }
  }
}
