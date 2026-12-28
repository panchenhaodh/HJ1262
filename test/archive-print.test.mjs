import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {create,operate} from '../lib/experiment.mjs';

const ctx={};
ctx.window=ctx;
for(const file of ['record-print.js','result-layout.js'])
  runInNewContext(readFileSync(new URL('../public/'+file,import.meta.url),'utf8'),ctx);
const {archivePages,stationery}=ctx.recordPrint;
const forms=pages=>Array.from(pages,p=>p.form);

// 省略 seats 时收齐所有回答，传空数组时模拟未收到任何回答便终止的记录。
function archived(sample,type,seats){
  const e={...create({sample,type,initial:10}),sequenceName:'项目'+sample};
  do {
    operate(e,'open',{});
    for(const t of e.tasks){
      if(seats&&!seats.includes(t.seat))continue;
      operate(e,'vote',{taskId:t.taskId,choice:t.key==='A'?'B':'A',confidence:type==='source'?null:'sure'},t.seat);
    }
    if(seats)operate(e,'stop',{reason:'模拟终止'});
  }while(e.phase==='ready');
  operate(e,'archive',{});
  return e;
}

test('按传入场次依次输出测定表和各工位个人表，跳过空工位，保留已归档内容',()=>{
  const records=[archived('乙','source',[3]),archived('甲','fugitive',[1,4]),archived('丙','ambient',[])];
  const before=structuredClone(records);
  const pages=archivePages(records);
  assert.deepEqual(forms(pages),['JL071','JL074','JL072','JL074','JL074','JL072']);
  assert.deepEqual(Array.from(pages,p=>p.items.find(i=>String(i.text).startsWith('项目')).text),
    ['项目乙','项目乙','项目甲','项目甲','项目甲','项目丙']);
  assert.deepEqual(forms(archivePages(records,'result')),['JL071','JL072','JL072']);
  assert.deepEqual(forms(archivePages(records,'personal')),['JL074','JL074','JL074']);
  const own=archivePages([records[1]],'personal',4);
  assert.deepEqual(forms(own),['JL074']);
  assert.ok(own[0].items.some(i=>String(i.text).includes('工位 04')));
  assert.throws(()=>archivePages([records[1]],'personal',2),/没有可打印/);
  assert.throws(()=>archivePages([records[2]],'personal'),/没有可打印/);
  assert.deepEqual(records,before);
});

test('归档已完成、待复核实验可混排，混排使用命名 A4 纸张，单向保留普通 @page',()=>{
  const records=[archived('A','ambient'),archived('B','source')];
  assert.deepEqual(records.map(e=>e.phase),['finished','review']);
  const {css,sheets}=stationery(archivePages(records));
  for(const [side,box] of [['landscape','841.9 595.3'],['portrait','595.3 841.9']]){
    assert.ok(css.includes('@page record-'+side+'{size:A4 '+side+';margin:0}'));
    assert.ok(css.includes('.original-sheet.'+side+'{page:record-'+side+';'));
    assert.ok(sheets.includes('class="original-sheet '+side+'"'));
    assert.ok(sheets.includes('viewBox="0 0 '+box+'"'));
  }
  assert.equal((sheets.match(/JL074\.svg/g)||[]).length,10);
  assert.match(stationery(archivePages(records,'result')).css,/@page \{size:A4 landscape/);
  assert.match(stationery(archivePages(records,'personal')).css,/@page \{size:A4 portrait/);
  assert.throws(()=>stationery([{form:'未知',items:[]}]),/表式/);
});

test('拒绝混入未归档或重复记录、无效模式及跨场指定工位，移除旧直打入口',()=>{
  const a=archived('一','source',[1]), b=archived('二','source',[2]);
  for(const key of ['personal','result','batch'])assert.equal(ctx.recordPrint[key],undefined);
  for(const invalid of [[],null,a])assert.throws(()=>archivePages(invalid),/归档/);
  for(const patch of [{archivedAt:null},{archivedAt:'无效时间'},{phase:'open'}])
    assert.throws(()=>archivePages([a,{...b,...patch}]),/归档/);
  assert.throws(()=>archivePages([a,structuredClone(a)],'personal'),/重复/);
  assert.throws(()=>archivePages([{...a,id:''}]),/编号/);
  assert.throws(()=>archivePages([a],'batch'),/打印内容/);
  for(const seat of [0,-1,1.5,'1',true])assert.throws(()=>archivePages([a],'personal',seat),/工位/);
  for(const mode of ['all','result'])assert.throws(()=>archivePages([a],mode,1),/工位/);
  assert.throws(()=>archivePages([a,b],'personal',1),/单场/);
});
