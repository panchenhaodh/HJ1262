import {randomBytes} from 'node:crypto';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {siteOrigin} from './nas.mjs';

const dir=fileURLToPath(new URL('./private/',import.meta.url));
const file=fileURLToPath(new URL('./private/access.json',import.meta.url));
function show(){
  if(!process.stdout.isTTY) throw new Error('仅可在私有交互终端中查看，禁止重定向输出到日志');
  const {origin,codes}=JSON.parse(readFileSync(file,'utf8'));
  codes.forEach((code,i)=>console.log(origin+(i?'/seat/'+i+'/':'/admin/')+'   '+code));
}
if(process.argv[2]==='--show'){
  show();
}else{
  const requested=process.argv[2]??process.env.LAB_PUBLIC_ORIGIN;
  if(!requested) throw new Error('请提供完整站点，例如 node init-nas.mjs https://hj1262.example.com');
  const {origin}=siteOrigin(requested);
  if(process.env.LAB_PUBLIC_ORIGIN && process.env.LAB_PUBLIC_ORIGIN!==origin) throw new Error('初始化地址和远程服务配置不匹配');
  const codes=Array.from({length:7},()=>randomBytes(18).toString('base64url'));
  mkdirSync(dir,{recursive:true,mode:0o700});
  try{
    writeFileSync(file,JSON.stringify({origin,codes},null,2)+'\n',{mode:0o600,flag:'wx'});
    console.log('已初始化 7 个独立测试入口，访问码仅保存在私有配置文件。');
  }catch(error){
    if(error.code==='EEXIST') throw new Error('已存在配置，未覆盖。请检查站点及既有访问码。');
    throw error;
  }
}
