// 纯解析函数。前端预览与服务端复核可共用同一份规则。
const fields = {
  sample: ['样品编号', '样品号', '样品编码', '样本编号', '编号'],
  type: ['样品类型', '样品类别', '样本类型', '类型', '类别'],
  point: ['采样点位', '采样地点', '采样位置', '监测点位', '点位名称', '点位'],
  sampledAt: ['采样时间', '采样日期时间', '采样日期', '采样开始时间'],
  initial: ['初始稀释倍数', '起始稀释倍数', '初始倍数', '起始倍数', '稀释倍数'],
  count: ['嗅辨人数', '嗅辨员人数', '嗅辨员数量', '参试人数', '人数'],
  k: ['预稀释倍数', '预稀释倍数k', '预稀释倍率', '预稀释系数', '预稀释'],
};
const types = {
  ambient: ['环境空气', '环境空气样品', '环境', '空气'],
  fugitive: ['无组织排放监控点空气', '无组织排放监控点空气样品', '无组织排放监控点', '无组织排放', '无组织'],
  source: ['固定污染源废气', '固定污染源废气样品', '固定污染源', '固定源废气', '固定源', '有组织排放', '有组织', '废气'],
};
const aliases = entries => new Map(Object.entries(entries).flatMap(([key, names]) =>
  [key.toLowerCase(), ...names].map(name => [name, key])));
const fieldNames = aliases(fields);
const typeNames = aliases(types);
const normalize = value => value.toLowerCase().replace(/\s+/g, '');
const initialAir = [10, 100, 1000, 10000, 100000];
const initialSource = [10, 30, 100, 300, 1000, 3000, 10000, 30000, 100000];

export const template = [
  Object.values(fields).map(names => names[0]).join(','),
  'HJ-001,环境空气,厂区东侧,2026-12-25 09:00,10,6,1',
  'HJ-002,固定污染源废气,一号排气筒,2026-12-25 09:30,30,4,1',
].join('\r\n');

function fail(line, message) {
  throw new Error(`第 ${line} 行，${message}`);
}

// 编号和点位均为单行字段。支持 CSV 的双引号转义，保留中间空列。
function splitRow(row, sep, line) {
  const cells = [];
  let cell = '', quoted = false, closed = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (row[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === sep) {
      cells.push(cell.trim());
      cell = '';
      closed = false;
    } else if (ch === '"' && !closed && !cell.trim()) {
      quoted = true;
    } else if (ch === '"' || (closed && ch.trim())) {
      fail(line, '双引号位置有误，字段中的双引号请写成两个双引号');
    } else cell += ch;
  }
  if (quoted) fail(line, '双引号未闭合，单元格内不能换行');
  cells.push(cell.trim());
  while (cells.at(-1) === '') cells.pop();
  return cells;
}

function headers(cells, line) {
  const keys = cells.map(cell => fieldNames.get(normalize(cell).replace(/[（(](?:倍|人|k)[）)]$/, '')));
  if (!keys.includes('sample')) {
    if (keys[0] && keys.length > 1) fail(line, '表头缺少样品编号');
    return null;
  }
  if (keys.includes(undefined)) fail(line, `第 ${keys.indexOf(undefined) + 1} 列的表头无法识别`);
  if (new Set(keys).size !== keys.length) fail(line, '表头含重复字段');
  return keys;
}

function parseTime(value, line) {
  if (!value) return '';
  const parts = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!parts) fail(line, '采样时间应为 YYYY-MM-DD HH:mm 或 YYYY/M/D H:mm，可包含秒');
  const [, y, , m, d, h, minutes, seconds = '00'] = parts;
  // 输入一律按北京时间解释，避免因浏览器和 NAS 的系统时区不同产生时差。
  const date = new Date(Date.UTC(+y, +m - 1, +d, +h, +minutes, +seconds));
  if (date.getUTCFullYear() !== +y || date.getUTCMonth() !== +m - 1 || date.getUTCDate() !== +d ||
      +h > 23 || +minutes > 59 || +seconds > 59) fail(line, '采样时间不是有效的日期或时刻');
  return new Date(date.getTime() - 8 * 3600000).toISOString();
}

function numeric(value) {
  return /^\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) : NaN;
}

function parseRow(row, defaults, line) {
  const { sample = '', point = '' } = row;
  if (!sample || sample.length > 64 || /[\x00-\x1f]/.test(sample)) fail(line, '样品编号应为 1～64 个字符');
  if (point.length > 120 || /[\x00-\x1f]/.test(point)) fail(line, '采样点位最多 120 个字符，不能包含控制字符');
  const defaultType = typeNames.get(normalize(defaults.type || 'ambient'));
  const type = row.type ? typeNames.get(normalize(row.type)) : defaultType;
  if (!type) fail(line, '样品类型请选择环境空气、无组织排放或固定污染源废气');
  const base = type === defaultType ? defaults : {};
  const source = type === 'source';
  const initial = numeric(row.initial || (base.initial ?? 10));
  const count = numeric(row.count || (base.count ?? (source ? 4 : 6)));
  const k = numeric(row.k || (base.k ?? 1));
  if (!(source ? initialSource : initialAir).includes(initial)) fail(line, '初始稀释倍数不在该类型的稀释梯度内');
  if (!(source ? [4, 5, 6] : [6]).includes(count)) fail(line, source ? '固定源模拟嗅辨人数须为 4、5 或 6' : '该类型嗅辨人数须为 6');
  if (!(k >= 1 && k <= 1000000) || (!source && k !== 1)) {
    fail(line, source ? '预稀释倍数须在 1～1000000 之间' : '该类型预稀释倍数须为 1');
  }
  return { sample, type, initial, count, k, point, sampledAt: parseTime(row.sampledAt, line) };
}

export function parseSamples(text, defaults = {}) {
  if (typeof text !== 'string') throw new TypeError('请输入样品文本');
  const sep = text.includes('\t') ? '\t' : ',';
  const samples = [], seen = new Map();
  let columns;
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  for (const [index, row] of lines.entries()) {
    const line = index + 1;
    const cells = splitRow(row, sep, line);
    if (!cells.length) continue;
    if (!columns) {
      columns = headers(cells, line);
      if (columns) continue;
      columns = Object.keys(fields);
    }
    if (samples.length >= 200) fail(line, '每批最多导入 200 个样品');
    if (cells.length > columns.length) fail(line, '列数超出预期，请检查分隔符或表头');
    const values = Object.fromEntries(cells.map((value, i) => [columns[i], value]));
    const item = parseRow(values, defaults, line);
    if (seen.has(item.sample)) fail(line, `样品编号与第 ${seen.get(item.sample)} 行重复`);
    seen.set(item.sample, line);
    samples.push(item);
  }
  if (!samples.length) throw new Error('请至少填写一行样品数据');
  return samples;
}
