import test from 'node:test';
import assert from 'node:assert/strict';
import {readTrialOrigin,trialConfig} from '../public-trial.mjs';
test('临时服务只取隧道生成的准确 HTTPS 主机',()=>{
  const allowed='https://test-code-example.trycloudflare.com';
  assert.equal(readTrialOrigin('INF |  '+allowed+'          |'),allowed);
  for(const line of ['http://test.trycloudflare.com',allowed+'.other.example',allowed+'/x','https://a.b.trycloudflare.com','https://unknown.example','http://127.0.0.1:18080','https://test.trycloudflare.com:8080'])assert.equal(readTrialOrigin(line),undefined);
});
test('公网期限不超过一天，拒绝过期、额外参数和重复角色',()=>{
  const good={codeHashes:Array.from({length:7},(_,i)=>String(i).repeat(64)),expiresAt:86400000};
  assert.equal(trialConfig(good,0),good);
  for(const bad of [{expiresAt:86400001},{expiresAt:0},{forwardTo:'dummy'},{codeHashes:Array(7).fill('0'.repeat(64))}]){
    assert.throws(()=>trialConfig({...good,...bad},0));
  }
});
