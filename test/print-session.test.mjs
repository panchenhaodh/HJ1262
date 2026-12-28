import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate as flush} from 'node:timers/promises';
import {runInNewContext} from 'node:vm';

const script=readFileSync(new URL('../public/record-print.js',import.meta.url),'utf8');
const layout=readFileSync(new URL('../public/result-layout.js',import.meta.url),'utf8');
const record={id:'example-1',sample:'示例一',type:'ambient',phase:'stopped',run:1,count:6,
  archivedAt:'2026-12-25T00:01:00Z',createdAt:'2026-12-25T00:00:00Z',
  steps:[],levels:[],groups:[],stats:[],round:1,dilution:10,
  tasks:[{taskId:'T1',seat:1,key:'A',choice:'A',correct:true,blind:'D01',confidence:'sure',submittedAt:'2026-12-25T00:00:50Z'}]};
const title='01 号工位 · 嗅辨实验室';

function setup(){
  const nodes=new Set(), timers=new Set(), prints=[];
  let now=0;
  function setTimeout(fn,ms){
    const timer={fn,at:now+ms};
    timers.add(timer);
    return timer;
  }
  function tick(ms){
    const end=now+ms;
    for(;;){
      const timer=[...timers].sort((a,b)=>a.at-b.at)[0];
      if(!timer || timer.at>end) break;
      now=timer.at;
      timers.delete(timer);
      timer.fn();
    }
    now=end;
  }
  const image={decode:async()=>{}};
  const append=node=>nodes.add(node);
  const document={
    title,head:{append},body:{append},fonts:{ready:Promise.resolve()},
    getElementById:id=>[...nodes].find(n=>n.id===id)??null,
    createElement:tag=>({
      tag,setAttribute(){},get isConnected(){return nodes.has(this);},
      remove(){nodes.delete(this);},
      querySelectorAll(selector){return selector==='img'?Array.from(this.innerHTML.matchAll(/<img /g),()=>image):[];}
    })
  };
  const media=Object.assign(new EventTarget(),{matches:false});
  const window=Object.assign(new EventTarget(),{
    document,setTimeout,clearTimeout:t=>timers.delete(t),matchMedia:()=>media,
    print(){
      assert.ok(document.getElementById('record-paper'));
      assert.ok([...nodes].some(n=>n.tag==='style' && n.textContent.includes('@page')));
      assert.notEqual(document.title,title);
      prints.push(document.title);
      media.matches=true;
    }
  });
  const ctx={window,document,setTimeout,clearTimeout:window.clearTimeout,matchMedia:window.matchMedia};
  runInNewContext(script,ctx);
  window.recordPrint=ctx.recordPrint;
  runInNewContext(layout,ctx);
  ctx.resultPages=window.resultPages;
  const {archive}=ctx.recordPrint;
  const start=isCurrent=>archive([record],'personal',1,isCurrent);
  function close(by='afterprint'){
    media.matches=false;
    if(by==='afterprint') window.dispatchEvent(new Event('afterprint'));
    else media.dispatchEvent(Object.assign(new Event('change'),{matches:false}));
  }
  function clean(){
    assert.equal(document.title,title);
    assert.equal(nodes.size,0,'应移除分页节点和临时样式');
  }
  return {start,archive,close,clean,prints,tick,media,image,document,window};
}

test('多场横纵向混排只打开一个预览，等待全部底图后再打印',async()=>{
  const s=setup(), pending=Promise.withResolvers();
  let decoded=0;
  s.image.decode=()=>++decoded===4?pending.promise:Promise.resolve();
  const second={...record,id:'example-2',type:'source',sample:'示例二'};
  await assert.rejects(s.archive([record,{...second,archivedAt:null}]),/归档/);
  s.clean();
  const job=s.archive([record,second]);
  await flush();
  assert.equal(decoded,4);
  assert.equal(s.prints.length,0);
  pending.resolve();
  await job;
  assert.equal(s.prints.length,1);
  assert.match(s.document.getElementById('record-paper').innerHTML,/JL072\.svg.*JL074\.svg.*JL071\.svg.*JL074\.svg/s);
  s.close();
  s.clean();
});

for(const resource of ['图片','字体']) test(resource+'准备超过 8 秒可重试，迟到的资源不会再次弹窗',async()=>{
  const s=setup(), pending=Promise.withResolvers();
  if(resource==='图片') s.image.decode=()=>pending.promise;
  else s.document.fonts.ready=pending.promise;
  const failed=assert.rejects(s.start());
  await flush();
  s.tick(7999);
  assert.ok(s.document.getElementById('record-paper'));
  s.tick(1);
  await failed;
  s.clean();
  s.image.decode=async()=>{};
  s.document.fonts.ready=Promise.resolve();
  await s.start();
  pending.resolve();
  await flush();
  assert.equal(s.prints.length,1);
  assert.ok(s.document.getElementById('record-paper'));
  s.close();
  s.clean();
});

test('连续点击只准备一次，取消后立即重打，媒体事件也能结束打印',async()=>{
  const s=setup(), pending=Promise.withResolvers();
  s.image.decode=()=>pending.promise;
  const first=s.start();
  await s.start();
  assert.equal(s.prints.length,0);
  pending.resolve();
  await first;
  await s.start();
  assert.equal(s.prints.length,1);
  s.close();
  s.clean();
  await s.start();
  assert.equal(s.prints.length,2);
  s.close('change');
  s.clean();
});

test('浏览器缺少结束事件时，已退出打印模式可直接重打，仍在打印模式最多保留 60 秒',async()=>{
  const s=setup();
  await s.start();
  s.media.matches=false;
  await s.start();
  assert.equal(s.prints.length,2);
  s.tick(59999);
  assert.ok(s.document.getElementById('record-paper'));
  s.tick(1);
  s.clean();
  await s.start();
  assert.equal(s.prints.length,3);
  s.close();
  s.clean();
});

test('加载失败及准备期间记录更新均不打印，恢复后可以重试',async()=>{
  const s=setup(), pending=Promise.withResolvers();
  s.image.decode=async()=>{throw Error('SVG 解码失败');};
  await assert.rejects(s.start());
  s.clean();
  let current=true;
  s.image.decode=()=>pending.promise;
  const stale=assert.rejects(s.start(()=>current),/已更新/);
  await flush();
  current=false;
  pending.resolve();
  await stale;
  s.clean();
  assert.equal(s.prints.length,0);
  await s.start(()=>true);
  assert.equal(s.prints.length,1);
  s.close();
  s.clean();
});

test('系统打印抛错或在返回前同步关闭预览，均恢复原标题和样式',async()=>{
  const s=setup(), print=s.window.print;
  s.window.print=()=>{throw Error('打印窗口无法打开');};
  await assert.rejects(s.start());
  s.clean();
  s.window.print=()=>{print();s.close();};
  await s.start();
  assert.equal(s.prints.length,1);
  s.clean();
});
