import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ambientLevel, ambientResult, nextDilution, sourceResult, summarize, threshold,
} from '../lib/calculation.mjs';

test('HJ 1262 表 E.1：逐票重建三级结果和最终浓度', () => {
  const rows = [
    '○△○△○××○×', '○○×○○○××○', '×○○×△○×△×',
    '△×○○×○×△○', '○○△○△△○××', '○○△×△○××○',
  ];
  const levels = [10, 100, 1000].map((dilution, i) => {
    const votes = rows.flatMap(row => [...row.slice(i * 3, i * 3 + 3)].map(mark => ({
      correct: mark !== '×', confidence: mark === '△' ? 'guess' : 'sure',
    })));
    return { dilution, ...ambientLevel(votes) };
  });
  assert.deepEqual(levels, [
    { dilution: 10, a: 11, b: 4, c: 3, m: 0.68 },
    { dilution: 100, a: 9, b: 5, c: 4, m: 0.59 },
    { dilution: 1000, a: 5, b: 2, c: 11, m: 0.31 },
  ]);
  assert.equal(ambientResult(levels.slice(0, 1)).status, 'continue');
  assert.equal(ambientResult(levels.slice(0, 2)).status, 'continue');
  const result = ambientResult(levels);
  assert.equal(result.status, 'done');
  assert.deepEqual([result.t1, result.t2, result.m1, result.m2], [100, 1000, 0.59, 0.31]);
  assert.deepEqual([result.alpha, result.beta], [0.04, 1]);
  assert.equal(result.raw.toFixed(4), '109.6478');
  assert.equal(result.value, 109);
});

test('环境样品：确认权重、错误计数、缺答和格式校验', () => {
  const wrong = { correct: false, confidence: 'guess' };
  const guess = { correct: true, confidence: 'guess' };
  const sure = { correct: true, confidence: 'sure' };
  assert.deepEqual(ambientLevel(Array(18).fill(wrong)), { a: 0, b: 0, c: 18, m: 0 });
  assert.equal(ambientLevel(Array(18).fill(guess)).m, 0.33);
  assert.equal(ambientLevel(Array(18).fill(sure)).m, 1);
  // (3 + 3 × 0.33) / 18 = 0.22166…
  assert.equal(ambientLevel([...Array(3).fill(sure), ...Array(3).fill(guess), ...Array(12).fill(wrong)]).m, 0.22);
  // 0.165 和 0.055 均取末位偶数，不能一律向上取整。
  assert.equal(ambientLevel([...Array(9).fill(guess), ...Array(9).fill(wrong)]).m, 0.16);
  assert.equal(ambientLevel([...Array(3).fill(guess), ...Array(15).fill(wrong)]).m, 0.06);
  assert.throws(() => ambientLevel(Array(17).fill(sure)), /18/);
  assert.throws(() => ambientLevel(Array(18)), /自信度/);
  assert.throws(() => ambientLevel(Array(18).fill({ correct: 'false', confidence: 'guess' })), /自信度/);
  assert.throws(() => ambientLevel(Array(18).fill({ correct: true })), /自信度/);
});

test('环境样品：首级终止保留限定符，缺失上一级时不外推', () => {
  const first = m => ambientResult([{ dilution: 10, m }]);
  for (const [m, qualifier] of [[0.57, '<'], [0.58, '=']]) {
    const result = first(m);
    assert.equal(result.status, 'done');
    assert.equal(result.qualifier, qualifier);
    assert.equal(result.value, 10);
  }
  assert.equal(first(0.59).status, 'continue');
  assert.equal(ambientResult([{ dilution: 100, m: 0.57 }]).status, 'review');
  assert.equal(ambientResult([{ dilution: 10, m: 0.8 }, { dilution: 100, m: 0.58 }]).value, 100);
  assert.equal(ambientResult([{ dilution: 100, m: 0.59 }, { dilution: 1000, m: 0.51 }]).alpha, 0.12);
  assert.equal(ambientResult([{ dilution: 10, m: 0.8 }, { dilution: 1000, m: 0.46 }]).status, 'review');
  assert.equal(ambientResult([{ dilution: 10, m: 0.58 }, { dilution: 100, m: 0.5 }]).status, 'review');
  assert.equal(first(null).status, 'review');
});

test('稀释梯度和固定源个人阈值', () => {
  const sequence = [10, 30, 100, 300, 1000, 3000, 1e4, 3e4, 1e5, 3e5];
  for (const [i, level] of sequence.slice(0, -1).entries()) {
    assert.equal(nextDilution('source', level), sequence[i + 1]);
  }
  assert.equal(nextDilution('ambient', 10), 100);
  assert.equal(nextDilution('fugitive', 1000), 10000);
  assert.throws(() => nextDilution('source', 20), RangeError);
  assert.throws(() => nextDilution('ambient', 30), RangeError);
  assert.equal(nextDilution('ambient', 1e15), null);
  assert.equal(threshold(1000, 3000), 3.24);
  assert.equal(threshold(3000, 10000), 3.74);
  assert.equal(threshold(null, 30), null);
  assert.equal(threshold(10, 100), null);
  assert.equal(threshold(30, 30), null);
});

const firstGroup = [[1000, 3000], [3000, 10000], [300, 1000], [1000, 3000]].map(args => threshold(...args));
const secondGroup = [[300, 1000], [300, 1000], [1000, 3000], [300, 1000]].map(args => threshold(...args));

test('HJ 1262 表 E.2：两组均值、样本标准差、配对 t 检验和浓度', () => {
  assert.deepEqual(firstGroup, [3.24, 3.74, 2.74, 3.24]);
  assert.deepEqual(secondGroup, [2.74, 2.74, 3.24, 2.74]);
  assert.equal(summarize(firstGroup).mean, 3.24);
  assert.equal(summarize(secondGroup).mean, 2.86);
  assert.equal(summarize(firstGroup).sd.toFixed(4), '0.4082');
  assert.equal(summarize(secondGroup).sd, 0.25);
  assert.equal(sourceResult([firstGroup]).status, 'repeat');
  const result = sourceResult([firstGroup, secondGroup]);
  assert.equal(result.status, 'done');
  assert.equal(result.tests[0].t.toFixed(3), '1.046');
  assert.equal(result.tests[0].critical, 3.182);
  assert.equal(result.tests[0].pass, true);
  assert.deepEqual(result.selected, [1, 2]);
  assert.equal(result.mean, 3.05);
  // 标准算例展示前四位小数，实际保留完整精度，最后才计算整数浓度。
  assert.equal(Math.trunc(result.raw * 1e4) / 1e4, 1122.0184);
  assert.equal(result.value, 1122);
  // 预稀释系数必须先参与回算，不能先将原浓度截成整数。
  assert.equal(sourceResult([firstGroup, secondGroup], 100).value, 112201);
});

test('固定源：附录 D 双侧 95% 临界值按人数选取', () => {
  for (const [extra, critical] of [[[], 3.182], [[2.74], 2.776], [[2.74, 3.24], 2.571]]) {
    const result = sourceResult([[...firstGroup, ...extra], [...secondGroup, ...extra]]);
    assert.equal(result.tests[0].critical, critical);
  }
});

test('固定源：补测仅在通过检验的配对唯一时计算', () => {
  const x = [1.24, 1.74, 1.24, 1.74];
  const y = [3.24, 3.74, 3.24, 3.24];
  assert.equal(sourceResult([x, y]).status, 'supplement');
  const z = [1.24, 1.24, 1.74, 1.74];
  const result = sourceResult([x, y, z]);
  assert.equal(result.status, 'done');
  assert.deepEqual(result.selected, [1, 3]);
  assert.equal(result.mean, 1.49);
  assert.equal(result.value, 30);
  for (const [third, count] of [[[1.24, 3.74, 1.24, 3.74], 2], [[5.24, 5.24, 5.74, 5.74], 0]]) {
    const review = sourceResult([x, y, third]);
    assert.equal(review.tests.filter(check => check.pass).length, count);
    assert.equal(review.status, 'review');
    assert.equal(review.value, undefined);
  }
});

test('固定源：首级选错、人数不符、零方差、无效预稀释倍率均不出浓度', () => {
  assert.equal(sourceResult([[null, 2.74, 2.74, 2.74]]).status, 'review');
  assert.equal(sourceResult([firstGroup, secondGroup.slice(0, 3)]).status, 'review');
  assert.equal(sourceResult([firstGroup, secondGroup], 0).status, 'review');
  assert.equal(sourceResult([firstGroup, secondGroup], Infinity).status, 'review');
  assert.deepEqual(summarize([1.24, null]), { mean: null, sd: null });
  for (const group of [Array(4).fill(2.74), firstGroup, firstGroup.map(x => x + 0.5)]) {
    const result = sourceResult([firstGroup, group]);
    assert.equal(result.status, 'review');
    assert.equal(result.tests[0].pass, null);
    assert.equal(result.tests[0].t, null);
    assert.equal(result.value, undefined);
  }
});
