import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {create, operate} from '../lib/experiment.mjs';
import {examples} from '../lib/examples.mjs';
import {ambientResult} from '../lib/calculation.mjs';

const window = {};
window.window=window;
for(const script of ['record-print.js','result-layout.js']){
  runInNewContext(readFileSync(new URL('../public/'+script, import.meta.url), 'utf8'), window);
}
const sample = {sample:'R-001', type:'ambient', initial:10};
const wrong = {A:'B', B:'C', C:'A'};

function render(e) {
  // 与存档加载时一样，末级记录与当前任务列表没有共享的对象引用。
  const copy = JSON.parse(JSON.stringify(e));
  const pages = structuredClone(window.resultPages(copy));
  assert.deepEqual(copy, JSON.parse(JSON.stringify(e)));
  for (const {items} of pages) {
    for (const {x,y,w,h,text,white} of items) {
      assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x+w <= 841.9 && y+h <= 595.3);
      if (!white) assert.doesNotMatch(text, /undefined|null|NaN|徐颖超/);
    }
  }
  return pages;
}
const texts = page => page.items.filter(i => !i.white).map(i => i.text);
const at = (page, x, y) => page.items.find(i => !i.white && i.x <= x && x < i.x+i.w && i.y <= y && y < i.y+i.h)?.text;
const marks = page => texts(page).filter(s => ['○','△','×'].includes(s));

function round(e, mark) {
  operate(e, 'open', {});
  for (const {seat,taskId,key} of e.tasks) {
    const m = mark(seat);
    operate(e, 'vote', {taskId, choice:m === '×' ? wrong[key] : key,
      confidence:e.type === 'source' ? null : m === '△' ? 'guess' : 'sure'}, seat);
  }
}

test('JL072 附录 E.1 三个稀释级全部保留，最后两级同页，答案、判定与计算对应', () => {
  const e = create(sample);
  const [example] = examples();
  for (let i = 0; i < 9; i++) round(e, seat => example.marks[seat - 1][i]);
  e.confirmations = {1:{code:'S01', name:'不应打印姓名'}};
  e.recordInfo = {project:'测试项目', date:'2026-02-01'};
  const pages = render(e);
  assert.deepEqual(pages.map(p => p.form), ['JL072','JL072']);
  const [first,last] = pages;
  assert.equal(at(first, 660, 516), '1');
  assert.equal(at(last, 715, 516), '2');
  assert.equal(at(last, 280, 99), '测试项目');
  assert.equal(at(last, 640, 99), '2026-02-01');
  assert.equal(at(last, 108, 217), 'S01');
  assert.equal(at(last, 108, 252), '02 待确认');
  assert.ok(!JSON.stringify(pages).includes('不应打印姓名'));
  assert.match(at(first, 300, 165), /10 .*300 mL/);
  assert.equal(at(first, 550, 165), undefined);
  assert.match(at(last, 300, 165), /100 .*30 mL/);
  assert.match(at(last, 550, 165), /1000 .*3 mL/);
  assert.deepEqual([first,last].map(p => marks(p).length), [18,36]);
  const t = e.steps[3].tasks[0];
  assert.equal(at(last, 215, 210), t.key);
  assert.equal(at(last, 255, 210), t.choice + '-');
  assert.equal(at(last, 235, 226), '△');
  assert.equal(at(last, 380, 226), '×');
  assert.equal(at(last, 575, 210), e.steps[7].tasks[0].choice + '+');
  assert.deepEqual([223,249,276,471,498,525].map(x => at(last,x,427)), ['9','5','4','5','2','11']);
  assert.match(at(last, 280, 440), /0.59/);
  assert.match(at(last, 550, 440), /0.31/);
  assert.equal(at(first, 280, 458), undefined);
  assert.equal(at(last, 235, 456), '0.04');
  assert.equal(at(last, 235, 468), 'β = 1');
  assert.equal(at(last, 280, 458), 'Y = 109');
});

test('JL072 无组织首级终止区分小于、等于和待复核，上海日期跨日不丢失', () => {
  for (const [initial, expected] of [[10,'Y < 10'], [10,'Y = 10'], [100,undefined]]) {
    const e = create({...sample, type:'fugitive', initial});
    if (expected === 'Y = 10') {
      // 18 次离散计分无法恰好得到 0.58，直接验证给定边界汇总值的表式。
      e.levels = [{dilution:10, m:0.58}];
      e.result = ambientResult(e.levels);
      e.phase = 'finished';
    } else {
      for (let i = 0; i < 3; i++) round(e, () => '×');
    }
    e.createdAt = '2026-12-31T16:00:00.000Z';
    delete e.recordInfo;
    const [p] = render(e);
    assert.equal(at(p, 630, 100), '2027-01-01');
    assert.ok(texts(p).includes('无组织排放监控点'));
    assert.equal(at(p, 280, 458), expected);
    assert.equal(at(p, 235, 456), undefined);
    assert.equal(at(p, 235, 468), undefined);
    if (initial === 100) assert.ok(texts(p).includes('待复核'));
  }
});

function source(count, errors, k = 1) {
  const e = create({...sample, type:'source', initial:30, count, k});
  while (e.phase === 'ready' && e.run <= errors.length) {
    round(e, seat => e.dilution === errors[e.run - 1][seat - 1] ? '×' : '○');
  }
  return e;
}

test('JL071 附录 E.2 实验分开，首错后不填答案，遮住预填姓名及固定 t 值', () => {
  const e = source(4, [[3000,10000,1000,3000], [1000,1000,3000,1000]]);
  e.recordInfo = {project:'项目甲', date:'2026-10-02', temperature:'0', humidity:'51.8'};
  const pages = render(e);
  assert.deepEqual(pages.map(p => p.form), ['JL071','JL071']);
  const [p,q] = pages;
  for (const page of pages) {
    for (const [x,y] of [[75,195],[101,203],[687,207],[723,216]]) {
      assert.ok(page.items.some(i => i.white && i.x < x && x < i.x+i.w && i.y < y && y < i.y+i.h));
    }
    assert.equal(at(page, 680, 511), page === p ? '1' : '2');
    assert.equal(at(page, 750, 511), '2');
    assert.equal(at(page, 250, 451), 'Y = 1122');
    assert.match(at(page, 734, 191), /3.182/);
    assert.match(at(page, 734, 204), /1.0461.*无显著差异/);
    assert.match(at(page, 734, 238), /1、2/);
    assert.equal(at(page, 87, 315), undefined);
  }
  assert.deepEqual([630,680,730].map(x => at(p,x,98)), ['2026','10','02']);
  assert.equal(at(p, 591, 116), '0 ℃');
  assert.equal(at(p, 707, 116), '51.8 %');
  assert.equal(at(p, 210, 151), '30');
  assert.equal(at(p, 210, 165), '1.48');
  assert.equal(at(p, 210, 178), '100 mL');
  assert.equal(at(p, 460, 178), '300 μL');
  assert.equal(at(p, 411, 205), '×');
  assert.equal(at(p, 460, 205), undefined);
  assert.equal(at(p, 460, 232), '×');
  assert.equal(at(p, 658, 225), '3.74');
  assert.equal(at(p, 210, 423), '3.24');
  assert.equal(at(q, 210, 423), '2.86');
  assert.match(at(q, 480, 423), /3.05/);
});

test('JL071 五人和六人补测取实际临界值，三组配对、预稀释回算及选组可追溯', () => {
  for (const [n,critical,value] of [[5,'2.776',3690], [6,'2.571',3524]]) {
    const e = source(n, [[3000,10000,1000,3000,3000,1000], [100,100,100,300,300,300],
      [1000,1000,3000,1000,3000,3000]], 3);
    const pages = render(e);
    assert.equal(pages.length, 3);
    const p = pages[2];
    assert.equal(at(p, 734, 191), 't 临界值 = ' + critical);
    for (const [i,t] of e.result.tests.entries()) assert.ok(at(p, 734, 204 + 12*i).includes(t.t.toFixed(4)));
    assert.match(at(p, 734, 238), /1、3/);
    assert.match(at(p, 300, 423), /K = 3/);
    assert.equal(at(p, 250, 451), 'Y = ' + value);
    assert.equal(at(p, 658, 342), n === 6 ? '3.24' : undefined);
  }
});

test('JL071 第十级换页，终止时保留未收齐的实际提交，不补填均值或判定', () => {
  const e = create({...sample, type:'source', count:4});
  for (let i = 0; i < 9; i++) round(e, () => '○');
  operate(e, 'open', {});
  const t = e.tasks[1];
  operate(e, 'vote', {taskId:t.taskId, choice:t.key}, t.seat);
  operate(e, 'stop', {reason:'测'.repeat(160)});
  const [first,last] = render(e);
  assert.equal(marks(first).length, 36);
  assert.deepEqual(marks(last), ['○']);
  assert.equal(at(last, 210, 151), '300000');
  assert.equal(at(last, 210, 178), '10 μL');
  assert.equal(at(last, 210, 205), undefined);
  assert.equal(at(last, 210, 232), '○');
  assert.equal(at(last, 210, 423), undefined);
  assert.equal(at(last, 250, 451), undefined);
  assert.equal(at(last, 734, 238), '已终止');
  assert.equal(texts(last).filter(s => s.startsWith('测')).join(''), e.result.reason);
});

test('JL071 首级答错不虚构上一倍数、阈值或检验结论', () => {
  const [p] = render(source(4, [[30,100,100,300]]));
  assert.equal(at(p, 734, 238), '待复核');
  assert.equal(at(p, 734, 191), undefined);
  assert.equal(at(p, 658, 198), undefined);
  assert.equal(at(p, 210, 423), undefined);
  assert.equal(at(p, 250, 451), undefined);
});
