import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSamples, template } from '../public/import.mjs';

const source = { type: 'source', initial: 30, count: 5, k: 3 };
const ambient = { type: 'ambient', initial: 10, count: 6, k: 1 };
const blank = { point: '', sampledAt: '' };

test('保留编号前导零和次序，忽略空行，单列编号继承下拉默认值', () => {
  assert.deepEqual(parseSamples('\uFEFF 001 \r\n \r\n 002\r003\n', source), [
    { sample: '001', ...source, ...blank },
    { sample: '002', ...source, ...blank },
    { sample: '003', ...source, ...blank },
  ]);
  assert.deepEqual(parseSamples('样品编号\n001'), [{ sample: '001', ...ambient, ...blank }]);
});

test('Excel 粘贴的制表符列，列可重排且允许点位中含逗号', () => {
  const tsv = [
    '采样点位\t编号\t采样时间\t类型\t预稀释倍数 K\t初始稀释倍数（倍）\t嗅辨人数',
    '南门,上风向\tA-1\t2024/2/29 7:09\t无组织排放监控点空气\t\t100\t6',
    '排气口\tA-2\t2025-02-10 09:45:02\t固定源\t3.25\t3000\t4',
  ].join('\r\n');
  assert.deepEqual(parseSamples(tsv), [
    { sample: 'A-1', type: 'fugitive', point: '南门,上风向', sampledAt: '2024-02-28T23:09:00.000Z', count: 6, k: 1, initial: 100 },
    { sample: 'A-2', type: 'source', point: '排气口', sampledAt: '2025-02-10T01:45:02.000Z', count: 4, k: 3.25, initial: 3000 },
  ]);
});

test('无表头 CSV 支持空列、双引号转义、仅首列，匹配类型时继承用户选择', () => {
  const csv = '"S,01",废气,"1号""A"",排气口",2026/1/1 0:05:18,,6,4\nS-02\nS-03,环境空气';
  assert.deepEqual(parseSamples(csv, source), [
    { ...source, sample: 'S,01', point: '1号"A",排气口', sampledAt: '2025-12-31T16:05:18.000Z', count: 6, k: 4 },
    { ...source, sample: 'S-02', ...blank },
    { ...ambient, sample: 'S-03', ...blank },
  ]);
  assert.deepEqual(parseSamples('A-1,source', { type: 'ambient', initial: 100, count: 6, k: 1 }), [
    { sample: 'A-1', type: 'source', initial: 10, count: 4, k: 1, ...blank },
  ]);
});

test('中文全称、简称和代码统一映射类型', () => {
  const labels = ['环境空气', 'AMBIENT', '无组织排放', '无组织', 'fugitive', '固定污染源废气', '固定源', '废气', 'source'];
  const rows = labels.map((name, i) => i + ',' + name).join('\n');
  assert.deepEqual(parseSamples(rows).map(x => x.type), [
    'ambient', 'ambient', 'fugitive', 'fugitive', 'fugitive', 'source', 'source', 'source', 'source',
  ]);
});

test('下载模板可原样回读并覆盖两种计算流程', () => {
  const result = parseSamples('\uFEFF' + template);
  assert.equal(result.length, 2);
  assert.equal(result[0].type, 'ambient');
  assert.equal(result[1].type, 'source');
  assert.equal(result[1].count, 4);
  assert.ok(result.every(x => x.point && x.sample && x.sampledAt));
});

test('给出物理行号，拒绝同批重名以及超出 200 个样品', () => {
  assert.throws(() => parseSamples('样品编号\nA-1\n\nA-2\n A-1 '), /第 5 行.*第 2 行重复/);
  const batch = Array.from({ length: 200 }, (_, i) => 'S-' + i).join('\n');
  assert.equal(parseSamples('样品编号\n' + batch).length, 200);
  assert.throws(() => parseSamples('样品编号\n' + batch + '\nLAST'), /第 202 行.*200/);
});

test('不接受格式歧义、字段缺失、无效数值和超长字段', () => {
  for (const [row, message] of [
    [',环境空气', '样品编号'], ['A,未知类型', '样品类型'], ['A,source,,,20', '初始稀释倍数'],
    ['A,ambient,,,30', '初始稀释倍数'], ['A,ambient,,,,5', '嗅辨人数'], ['A,source,,,,7', '嗅辨人数'],
    ['A,source,,,,,0', '预稀释倍数'], ['A,source,,,,,1000001', '预稀释倍数'],
    ['A,source,,,,,1.2x', '预稀释倍数'], ['A,无组织,,,,,3', '预稀释倍数'],
    ['x'.repeat(65), '样品编号'], ['A,环境空气,' + 'x'.repeat(121), '采样点位'],
    ['"A,1', '双引号'], ['"A"1', '双引号'], ['A,环境空气,,,,,,extra', '列数'],
  ]) {
    assert.throws(() => parseSamples('S-01\n' + row), new RegExp('第 2 行.*' + message), row);
  }
  assert.throws(() => parseSamples('样品编号,未知字段\nA,10'), /第 1 行.*表头/);
  assert.throws(() => parseSamples('人数,样品类型\n4,固定源'), /第 1 行.*缺少样品编号/);
  assert.throws(() => parseSamples('编号,样品编号\nA,A'), /第 1 行.*重复/);
  assert.throws(() => parseSamples('样品编号\n\n'), /至少/);
});

test('严格校验时间，不将 2 月 30 日自动改成 3 月日期', () => {
  for (const time of ['2026/2/29 9:00', '2024/2/30 9:00', '2026-12-31 24:00', '2026-00-11 10:30',
    '2026-11-31 10:30', '2026-12-31 10:60', '2026-12-31 10:00:60', '2026-12-31', '无效日期']) {
    assert.throws(() => parseSamples('样品编号,采样时间\nA,' + time), /第 2 行.*采样时间/, time);
  }
});
