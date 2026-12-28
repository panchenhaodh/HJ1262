// Standalone Docker test image only. No fallback from the HTTPS service.
import {readFileSync} from 'node:fs';
import {start} from './server.mjs';
import {directTestGateway} from './nas.mjs';

if(import.meta.main){
  const config=JSON.parse(readFileSync(new URL('./http-config.json',import.meta.url),'utf8'));
  if(Object.keys(config).join()!=='codeHashes')throw Error('测试配置无效');
  const gateway=directTestGateway(config.codeHashes);
  const app=await start({gateway,host:'0.0.0.0',port:18443,dbPath:'/app/data/simulation.sqlite'});
  console.log('HJ1262 HTTP simulation ready · hj1262.lab.example:64443 · synthetic data only');
  let stopping=false;
  const stop=async()=>{if(!stopping){stopping=true;await app.close();}};
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
}
