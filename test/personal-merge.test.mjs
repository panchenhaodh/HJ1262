import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {create,operate} from '../lib/experiment.mjs';

const ctx={};
ctx.window=ctx;
for(const file of ['record-print.js','result-layout.js'])
  runInNewContext(readFileSync(new URL('../public/'+file,import.meta.url),'utf8'),ctx);
const {archivePages}=ctx.recordPrint;

// 用一个已归档的有效提交作为样本。固定日期、时间及袋号，独立控制归档后的表头和分页边界。
function record(sample,{sequenceId='seq-A',type='ambient',seat=1,name='示例甲',code='AB01',
  project='同名项目',date='2026-12-15',at='2026-12-15T01:01:00Z',signed=true,groups=1}={}){
  const e={...create({type,sample,initial:10}),sequenceId,sequenceName:'同名项目'};
  operate(e,'open',{});
  const t=e.tasks[seat-1];
  operate(e,'vote',{taskId:t.taskId,choice:t.key,confidence:type==='source'?null:'sure'},seat);
  operate(e,'stop',{reason:'模拟记录'});
  if(signed)operate(e,'confirm',{id:e.id,project:e.recordInfo.project,date:e.recordInfo.date,name,code},seat);
  operate(e,'archive',{});
  Object.assign(e.recordInfo,{project,date});
  if(signed)e.confirmations[seat].at=at;
  t.blind=sample[0]+'01';
  if(groups>1){
    // 长记录只参与个人表排版。复现存档读回后末轮在 steps、tasks 各有一份的情况。
    e.steps=Array.from({length:groups},(_,i)=>({tasks:[{...t,taskId:sample+'-'+i,
      blind:sample[0]+String(i+1).padStart(2,'0')}]}));
    e.tasks=structuredClone(e.steps.at(-1).tasks);
  }
  return e;
}

// 仅检查 JL074 的八个实际样品行，不依赖页脚备注或样品之间的打印顺序。
function rows(page){
  const edges=[198.6,257.6,313.2,372.9,434.3,494,555.9,615.4,673.9];
  const result=[];
  for(let i=0;i<8;i++){
    const cells=page.items.filter(c=>c.y>=edges[i] && c.y<edges[i+1]);
    if(!cells.length)continue;
    const labels=cells.filter(c=>c.x<120);
    const answers=cells.filter(c=>c.x>=120 && /^[ABC][+−-]?$/.test(c.text));
    const bags=cells.flatMap(c=>String(c.text).match(/[A-Z]\d{2}/g)??[]);
    assert.equal(labels.length,1,'每个有答案的样品行都应标明唯一的短编号');
    assert.ok(answers.length>0 && answers.length<=5);
    assert.equal(new Set(answers.map(c=>c.x)).size,answers.length,'每组答案占用不同列');
    assert.equal(bags.length,answers.length);
    assert.ok(bags.every(bag=>bag[0]===labels[0].text[0]),'袋号应属于本行样品');
    result.push({sample:labels[0].text,bags});
  }
  return result;
}

test('同一序列中已确认的同一人换工位、换确认时间、代号全半角及大小写变化仍合并',()=>{
  const records=[record('A1',{code:'ａｂ０１'}),record('B2',{seat:4,at:'2026-12-15T03:20:00Z'})];
  const before=structuredClone(records);
  for(const mode of ['personal','all']){
    const pages=archivePages(records,mode);
    const personal=pages.filter(p=>p.form==='JL074');
    assert.equal(personal.length,1);
    assert.deepEqual(rows(personal[0]).map(r=>r.sample).sort(),['A1','B2']);
    assert.ok(personal[0].items.some(i=>i.text==='示例甲'));
    assert.equal(pages.filter(p=>p.form==='JL072').length,mode==='all'?2:0);
  }
  assert.deepEqual(records,before);
});

test('同名序列不串场，缺少序列、归档表头不同、身份不一致或未确认都不得合并',()=>{
  for(const [label,a,b] of [
    ['不同序列',{}, {sequenceId:'seq-B'}],
    ['均无序列',{sequenceId:null},{sequenceId:null}],
    ['不同归档项目',{}, {project:'原归档项目'}],
    ['不同分析日期',{}, {date:'2026-12-16'}],
    ['同代号不同姓名',{}, {name:'示例乙'}],
    ['同姓名不同代号',{}, {code:'AB02'}],
    ['一人未确认',{}, {signed:false}],
    ['同一工位均未确认',{signed:false},{signed:false}]
  ]){
    const pages=archivePages([record('A1',a),record('B2',b)],'personal');
    assert.equal(pages.length,2,label);
    assert.ok(pages.every(page=>rows(page).length===1),label);
  }
});

test('JL074 每种样品另起一行，六组占两行，八行装满后第九行续页且不重不漏',()=>{
  const records=Array.from('ABCDEFGH',letter=>record(letter+'1',{groups:letter==='A'?6:2}));
  const before=structuredClone(records);
  const pages=archivePages(records,'personal');
  assert.equal(pages.length,2);
  const byPage=Array.from(pages,rows);
  assert.deepEqual(byPage.map(page=>page.length).sort(),[1,8]);
  const lines=byPage.flat();
  assert.deepEqual(lines.filter(r=>r.sample==='A1').map(r=>r.bags.length).sort(),[1,5]);
  const expected=Array.from('ABCDEFGH').flatMap(letter=>
    Array.from({length:letter==='A'?6:2},(_,i)=>letter+'0'+(i+1)));
  assert.deepEqual(lines.flatMap(r=>r.bags).sort(),expected.sort());
  assert.deepEqual(records,before);
});

test('混合打印不会因合并个人表而合并或遗漏每份测定表',()=>{
  const records=[record('A1'),record('B2',{type:'fugitive'}),record('C3',{type:'source',sequenceId:'seq-C'})];
  const before=structuredClone(records);
  for(const mode of ['all','result']){
    const pages=archivePages(records,mode);
    assert.equal(pages.filter(p=>p.form==='JL074').length,mode==='all'?2:0);
    assert.equal(pages.filter(p=>p.form==='JL071').length,1);
    assert.equal(pages.filter(p=>p.form==='JL072').length,2);
    for(const {sample} of records)
      assert.equal(pages.filter(p=>p.form!=='JL074' && p.items.some(i=>i.text===sample)).length,1);
  }
  assert.deepEqual(records,before);
});

test('同一人按实验时间排样，保留对应工位、确认时间、原代号及异常状态，预览和打印一致',()=>{
  const late=record('B2',{seat:4,code:'ab01',at:'2026-12-15T03:20:00Z'});
  const early=record('A1',{at:'2026-12-15T01:01:00Z'});
  early.createdAt='2026-12-15T01:00:00Z';
  late.createdAt='2026-12-15T03:00:00Z';
  const records=[late,early];
  const {pages,merged,details}=ctx.recordPrint.archivePlan(records);
  assert.equal(merged.length,1);
  assert.equal(merged[0].count,1);
  assert.deepEqual(Array.from(merged[0].people,p=>p.sample),['A1','B2']);
  assert.equal(details.reduce((n,row)=>n+row.people.length,0),2);
  const sheets=pages.filter(p=>p.form==='JL074');
  assert.deepEqual(sheets,archivePages(records,'personal'));
  assert.deepEqual(pages.filter(p=>p.form!=='JL074'),archivePages(records,'result'));
  const [page]=sheets;
  assert.deepEqual(rows(page).map(row=>row.sample),['A1','B2']);
  const notes=page.items.map(i=>i.text).join('\n');
  assert.match(notes,/第 1 行.*工位 01.*09:01:00.*已终止/);
  assert.match(notes,/第 2 行.*工位 04.*11:20:00.*ab01.*已终止/);
});

test('九个样品连续分页，翻页后重置行位置，另一个人单独从第一页开始',()=>{
  const records=Array.from('ABCDEFGHI',letter=>record(letter+'1'));
  records.push(record('J1',{name:'示例乙',seat:2,code:'AB02'}));
  const pages=archivePages(records,'personal');
  assert.deepEqual(Array.from(pages,page=>[rows(page).length,
    page.items.find(i=>i.x===420).text,page.items.find(i=>i.x===471).text]),[[8,1,2],[1,2,2],[1,1,1]]);
  assert.deepEqual(rows(pages[1])[0].sample,'I1');
  assert.ok(pages[1].items.some(item=>item.text==='示例甲'));
  assert.ok(pages[2].items.some(item=>item.text==='示例乙'));
});

test('同一样品中同名不同代号的两个人绝不共用签名栏',()=>{
  const a=record('A1',{code:'01'});
  const b=record('B1',{seat:2,code:'02'});
  a.tasks[1]={...a.tasks[1],choice:'B',confidence:'guess',submittedAt:a.createdAt,blind:'A02'};
  a.confirmations[2]={...b.confirmations[2]};
  const pages=archivePages([a,b],'personal');
  assert.equal(pages.length,2);
  const person=code=>pages.find(page=>page.items.some(i=>i.x===313&&i.text===code));
  assert.deepEqual(rows(person('01')).flatMap(row=>row.bags),['A01']);
  assert.deepEqual(rows(person('02')).flatMap(row=>row.bags).sort(),['A02','B01']);
  assert.equal(ctx.recordPrint.archivePlan([a,b],'personal').codeConflicts,1);
});

test('同名记录使用不同代号时，即使代号恰好都是工位号，也要分开打印并提示',()=>{
  const a=record('A1',{code:'01'}),b=record('B1',{seat:4,code:'04'});
  const records=[a,b];
  const before=structuredClone(records);
  const standard=ctx.recordPrint.archivePlan(records,'personal');
  assert.equal(standard.codeConflicts,1);
  assert.equal(standard.pages.length,2);
  assert.equal(standard.merged.length,0);
  assert.deepEqual(standard.pages,archivePages(records,'all').filter(p=>p.form==='JL074'));
  assert.deepEqual(Array.from(standard.pages,p=>p.items.find(item=>item.x===313).text).sort(),['01','04']);
  assert.deepEqual(records,before);
  for(const diff of [{seat:4,code:'04',name:'其他人'},
    {seat:4,code:'04',signed:false},{seat:4,code:'04',date:'2026-12-18'},
    {seat:4,code:'04',sequenceId:'另一个序列'}])
    assert.equal(ctx.recordPrint.archivePlan([a,record('B2',diff)],'personal').codeConflicts,0);
});
