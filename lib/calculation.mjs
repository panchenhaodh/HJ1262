// HJ 1262—2022 §8、§9、附录 D、E；HJ 905—2017 §7.1。
// 统计和判定只使用服务端已核对的答案，所有数组均按原顺序只读。
const CRITICAL_M = 58; // 以百分之一为单位
const T_95 = new Map([[3, 3.182], [4, 2.776], [5, 2.571]]);

// 非负整数之比修约到整数，恰好居中时取偶数。以整数计数避免 2.865 之类的误差。
function roundRatio(numerator, denominator) {
  const q = Math.floor(numerator / denominator);
  const twice = 2 * (numerator % denominator);
  return twice > denominator || (twice === denominator && q % 2 === 1) ? q + 1 : q;
}

function gradient(dilution) {
  if (!Number.isSafeInteger(dilution) || dilution < 10) return null;
  while (dilution % 10 === 0) dilution /= 10;
  return dilution;
}

export function nextDilution(type, current) {
  const leading = gradient(current);
  let next;
  if (type === 'source' && (leading === 1 || leading === 3)) {
    next = leading === 1 ? current * 3 : (current / 3) * 10;
  } else if ((type === 'ambient' || type === 'fugitive') && leading === 1) {
    next = current * 10;
  } else {
    throw new RangeError('样品类型与稀释梯度不匹配');
  }
  // 终止前仍可记录最后一份答案，由实验流程在无法准备下一级时转复核。
  return Number.isSafeInteger(next) ? next : null;
}

export function ambientLevel(votes) {
  if (!Array.isArray(votes) || votes.length !== 18) {
    throw new RangeError('每级须收齐 6 名嗅辨员各 3 次，共 18 条答案');
  }
  let a = 0, b = 0, c = 0;
  for (const vote of votes) {
    if (typeof vote?.correct !== 'boolean' || !['sure', 'guess'].includes(vote.confidence)) {
      throw new TypeError('请核对每条嗅辨结果和自信度，未作答不能计为错误');
    }
    if (!vote.correct) c++;
    else if (vote.confidence === 'sure') a++;
    else b++;
  }
  return { a, b, c, m: roundRatio(100 * a + 33 * b, 18) / 100 };
}

export function ambientResult(levels) {
  if (!Array.isArray(levels)) throw new TypeError('请提供按实验顺序记录的稀释级数据');
  if (!levels.length) return { status: 'continue', reason: '请完成首级嗅辨' };
  let previous;
  for (const level of levels) {
    if (gradient(level?.dilution) !== 1 || !Number.isFinite(level.m) ||
        level.m < 0 || level.m > 1 || Math.round(level.m * 100) / 100 !== level.m) {
      return { status: 'review', reason: '稀释倍数或小组平均正解率无效，请复核' };
    }
    if (previous && (previous.m <= 0.58 || level.dilution !== previous.dilution * 10)) {
      return { status: 'review', reason: '稀释梯度不连续或已有终止记录，请复核' };
    }
    previous = level;
  }
  const { dilution: t2, m: m2 } = levels.at(-1);
  if (m2 > 0.58) {
    return { status: 'continue', reason: 'M > 0.58，进入下一级稀释' };
  }
  if (levels.length === 1) {
    if (t2 !== 10) return { status: 'review', reason: '首级即终止且起始倍数高于 10，缺少上一级正解率' };
    return {
      status: 'done', reason: '首级 10 倍即终止', value: 10, qualifier: m2 < 0.58 ? '<' : '=',
    };
  }
  const { dilution: t1, m: m1 } = levels.at(-2);
  const first = Math.round(m1 * 100), last = Math.round(m2 * 100);
  const alpha = roundRatio(100 * (first - CRITICAL_M), first - last) / 100;
  const beta = Math.log10(t2 / t1);
  const raw = t1 * 10 ** (alpha * beta);
  return {
    status: 'done', reason: 'M ≤ 0.58，按相邻两级计算', t1, t2, m1, m2,
    alpha, beta, raw, value: Math.trunc(raw), qualifier: '',
  };
}

export function threshold(a1, a2) {
  // 首级选错时没有最大正确倍数，不能虚构上一级。
  if (![1, 3].includes(gradient(a1)) || ![1, 3].includes(gradient(a2))) return null;
  if (a2 !== nextDilution('source', a1)) return null;
  return Math.round(50 * (Math.log10(a1) + Math.log10(a2))) / 100;
}

const sum = values => values.reduce((total, value) => total + value, 0);
const validThreshold = x => Number.isFinite(x) && x > 0 && x <= Math.log10(Number.MAX_SAFE_INTEGER);
const cents = values => values.map(x => Math.round(x * 100));

// n × Σ(x²) − (Σx)² = n(n−1)S²。以百分之一为单位，全相同时精确为零。
function spread(xs) {
  return xs.length * sum(xs.map(x => x * x)) - sum(xs) ** 2;
}

export function summarize(values) {
  if (!Array.isArray(values) || !values.length || !Array.from(values).every(validThreshold)) {
    return { mean: null, sd: null };
  }
  const xs = cents(values);
  const n = xs.length;
  return {
    mean: roundRatio(sum(xs), n) / 100,
    sd: n > 1 ? Math.sqrt(spread(xs) / (n * (n - 1))) / 100 : null,
  };
}

function compare(groups, i, j) {
  const x = cents(groups[i]), y = cents(groups[j]);
  const n = x.length;
  const critical = T_95.get(n - 1);
  const pair = [i + 1, j + 1];
  // 公式（6）分子按表 E.2 修约组均值。分母用 S²(x−y) 等价计算
  // Sx² + Sy² − 2γSxSy，保持人员配对。任一组恒定时 γ 无定义。
  const d = spread(x.map((xi, index) => xi - y[index]));
  if (!spread(x) || !spread(y) || !d) return { pair, t: null, critical, pass: null };
  const diff = Math.abs(roundRatio(sum(x), n) - roundRatio(sum(y), n));
  const t = diff / Math.sqrt(d / (n * (n - 1) ** 2));
  return { pair, t, critical, pass: t < critical };
}

export function sourceResult(groups, k = 1) {
  const tests = [];
  const review = reason => ({ status: 'review', reason, tests });
  if (!Array.isArray(groups) || groups.length < 1 || groups.length > 3) {
    return review('固定源需要 1 至 3 次完整实验记录');
  }
  if (!Number.isFinite(k) || k < 1) return review('预稀释倍数须为不小于 1 的有效数值');
  const n = groups[0]?.length;
  if (!T_95.has(n - 1)) return review('模拟实验支持 4 至 6 名嗅辨员');
  for (const group of groups) {
    if (!Array.isArray(group) || group.length !== n) return review('各次实验人员无法配对，请复核');
    if (!Array.from(group).every(validThreshold)) return review('个人阈值缺失或无效，请检查是否首级选错');
  }
  if (groups.length === 1) return { status: 'repeat', reason: '请由同一组人员完成第二次实验', tests };
  tests.push(compare(groups, 0, 1));
  if (groups.length === 3) tests.push(compare(groups, 0, 2), compare(groups, 1, 2));
  if (tests.some(test => test.pass === null)) return review('组内或配对差值的方差为零，无法计算 t 检验');
  const passed = tests.filter(test => test.pass);
  if (passed.length === 0 && groups.length === 2) {
    return { status: 'supplement', reason: '两次结果有显著差异，请补做一次实验', tests };
  }
  if (passed.length === 0) return review('补测后仍没有通过 t 检验的组合');
  if (passed.length > 1) return review('多组通过 t 检验，需依据实验室预定规则复核选组');
  const selected = passed[0].pair;
  const { mean } = summarize(selected.flatMap(groupNumber => groups[groupNumber - 1]));
  const raw = 10 ** mean * k;
  const value = Math.trunc(raw);
  if (!Number.isSafeInteger(value)) return review('预稀释回算结果超出安全计算范围');
  return { status: 'done', reason: '两组阈值无显著差异', tests, selected, mean, raw, value, qualifier: '' };
}
