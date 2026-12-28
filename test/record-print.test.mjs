import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {create,operate,panel} from '../lib/experiment.mjs';
const ctx={};
ctx.window=ctx;
for(const file of ['record-print.js','result-layout.js'])runInNewContext(readFileSync(new URL('../public/'+file,import.meta.url),'utf8'),ctx);
const templates=ctx.recordPrint;
const project='示例纺织厂区 臭气浓度 无组织 第四季度';
for(const type of ['ambient','fugitive','source']) test(type+' 表头取自样品序列，结束前保盲，确认、归档和打印一致',()=>{
  const e={...create({type,sample:'独立编号',initial:10}),sequenceName:project};
  while(e.phase==='ready'){
    operate(e,'open',{});
    for(const t of e.tasks){
      assert.ok(!JSON.stringify(panel(e,t.seat)).includes(project));
      operate(e,'vote',{taskId:t.taskId,choice:t.key==='A'?'B':'A',confidence:type==='source'?null:'sure'},t.seat);
    }
  }
  assert.equal(e.recordInfo.project,project);
  const own=panel(e,1).personal;
  assert.equal(own.project,project);
  assert.ok(!JSON.stringify(own).includes(e.sample));
  assert.equal(templates.personalPages(own)[0].items[0].text,project);
  operate(e,'confirm',{id:e.id,project,date:own.date,name:'示例',code:'01'},1);
  operate(e,'archive',{});
  const copy=structuredClone(e);
  const result=ctx.resultPages(e);
  const people=templates.participants(e);
  assert.equal(result[0].form,type==='source'?'JL071':'JL072');
  assert.equal(people.length,e.count);
  for(const page of [...result,...people.flatMap(templates.personalPages)]){
    assert.equal(page.items.filter(item=>item.text===project).length,1);
    assert.ok(templates.stationery([page]).sheets.includes(project));
  }
  assert.deepEqual(e,copy);
});
test('旧版未确认记录自动使用序列名，不能在保存日期时改写名称',()=>{
  const e={...create({type:'ambient',sample:'未确认',initial:10}),sequenceName:project};
  operate(e,'open',{});
  operate(e,'vote',{taskId:e.tasks[0].taskId,choice:'A',confidence:'sure'},1);
  operate(e,'stop',{reason:'测试'});
  e.recordInfo.project='';
  const fields={id:e.id,revision:e.revision,date:'2026-10-01',temperature:'',humidity:''};
  assert.equal(templates.info(e).project,project);
  assert.equal(panel(e,1).personal.project,project);
  assert.throws(()=>operate(e,'recordInfo',{...fields,project:'覆盖名称'}),{status:409});
  operate(e,'recordInfo',fields);
  assert.equal(e.recordInfo.project,project);
  assert.equal(e.recordInfo.date,fields.date);
});
test('旧版已确认或已归档的自填项目保留原值，读取和打印不会改写记录',()=>{
  const e=create({type:'source',sample:'历史样品',initial:10});
  operate(e,'open',{});
  operate(e,'vote',{taskId:e.tasks[0].taskId,choice:'B'},1);
  operate(e,'stop',{reason:'结束示例'});
  e.recordInfo.project='原有项目';
  operate(e,'confirm',{id:e.id,name:'历史测试',code:'T1'},1);
  e.sequenceName=project;
  const check=()=>{
    const before=structuredClone(e);
    assert.equal(templates.info(e).project,'原有项目');
    assert.equal(templates.participants(e)[0].project,'原有项目');
    assert.ok(ctx.resultPages(e)[0].items.some(i=>i.text==='原有项目'));
    assert.deepEqual(e,before);
  };
  check();
  assert.equal(panel(e,1).personal.project,'原有项目');
  operate(e,'recordInfo',{id:e.id,revision:e.revision,date:e.recordInfo.date,temperature:'20',humidity:'40'});
  check();
  operate(e,'archive',{});
  check();
  e.confirmations={};
  check();
});
test('JL074 与工位视图逐条一致，不重复最后一轮且不伪造签名',()=>{
  const e=create({type:'ambient',sample:'单测一',initial:10});
  for(let i=0;i<3;i++){
    operate(e,'open',{});
    for(const t of e.tasks)operate(e,'vote',{taskId:t.taskId,choice:'ABC'.replace(t.key,'')[0],confidence:i===1?'guess':'sure'},t.seat);
  }
  const people=templates.participants(JSON.parse(JSON.stringify(e)));
  assert.equal(people.length,6);
  for(const person of people){
    assert.equal(person.entries.length,3);
    const own=panel(e,person.seat).personal;
    assert.deepEqual(structuredClone(person.entries),own.entries);
    const pages=templates.personalPages(own);
    assert.equal(pages.length,1);
    const markup=templates.stationery(pages);
    assert.match(markup.css,/size:A4 portrait/);
    assert.ok(markup.sheets.includes('未确认'));
    assert.ok(!markup.sheets.includes(e.sample));
    assert.match(markup.sheets,/JL074\.svg/);
    assert.equal((markup.sheets.match(/组 [A-Z]\d\d/g)||[]).length,3);
  }
  operate(e,'confirm',{id:e.id,name:'<测试>',code:'S01'},1);
  const p=templates.participants(e)[0];
  const one=templates.stationery(templates.personalPages(p));
  assert.match(one.sheets,/&lt;测试&gt;/);
  assert.match(one.sheets,/本人已确认/);
  assert.match(one.sheets,/单测一/);
  const air=templates.stationery(ctx.resultPages(e));
  assert.match(air.css,/size:A4 landscape/);
  assert.ok(air.sheets.includes('JL072.svg')&&!air.sheets.includes('JL074.svg'));
  assert.match(air.sheets,/Y &lt; 10/);
});
test('JL074 每页 40 组，超出续页，页码独立',()=>{
  const entries=Array.from({length:41},(_,i)=>({choice:'ABC'[i%3],blind:'A'+String(i).padStart(2,'0')}));
  const pages=templates.personalPages({seat:3,entries,sample:'W'.repeat(64)});
  assert.equal(pages.length,2);
  for(const [i,page] of pages.entries()){
    assert.equal(page.items.filter(item=>String(item.text).startsWith('组 ')).length,i?1:40);
    assert.equal(page.items.find(item=>item.x===420).text,i+1);
    assert.equal(page.items.find(item=>item.x===471).text,2);
    assert.ok(page.items.every(t=>t.x>=0&&t.y>=0&&t.x+t.w<=595.3&&t.y+t.h<=841.9));
  }
});
test('中途终止只保留已交记录，固定源不加自信度，结果不输出伪造浓度',()=>{
  const e=create({type:'source',sample:'固定源',initial:10});
  operate(e,'open',{});
  operate(e,'vote',{taskId:e.tasks[1].taskId,choice:'B'},2);
  operate(e,'stop',{reason:'未完成'});
  const people=templates.participants(e);
  assert.equal(people.length,1);
  const own=templates.stationery(templates.personalPages(people[0]));
  assert.ok(!own.sheets.includes('肯定')&&!own.sheets.includes('猜测'));
  const form=templates.stationery(ctx.resultPages(e));
  assert.ok(form.sheets.includes('JL071.svg')&&form.sheets.includes('已终止'));
});
