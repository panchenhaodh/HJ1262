import assert from 'node:assert/strict';
import test from 'node:test';
import { start } from '../server.mjs';

const sample = { sample: 'HJ-TEST-01', type: 'ambient', initial: 10, count: 6, k: 1 };
const sequenceName = '双端联调样品序列';
const wrongBag = { A: 'B', B: 'C', C: 'A' };

// 每个用例都经过七个真正的 HTTP 入口，不访问判定师和嗅辨员共享的内部对象。
async function lab(t) {
  const app = await start({ port: 0, host: '127.0.0.1', dbPath: ':memory:' });
  t.after(() => app.close());
  assert.equal(new Set(app.urls).size, 7);

  async function request(seat, path, data, denied = false) {
    const response = await fetch(app.urls[seat] + '/api/' + path, {
      ...(data !== undefined && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }),
      signal: AbortSignal.timeout(5000),
    });
    const body = await response.text();
    const detail = `端口索引 ${seat} /api/${path} HTTP ${response.status} ${body.slice(0, 350)}`;
    if (denied) {
      assert.ok(response.status >= 400 && response.status < 500, detail);
      return;
    }
    assert.ok(response.ok, detail);
    return JSON.parse(body);
  }
  return {
    state: (seat = 0) => request(seat, 'state'),
    action: (path, data = {}) => request(0, path, data),
    deny: (seat, path, data = {}) => request(seat, path, data, true),
    vote: (seat, data) => request(seat, 'vote', data),
    issue: (seat, data) => request(seat, 'issue', data),
  };
}

async function begin(api, item) {
  const { sequences } = await api.action('queue', { op: 'createSequence', name: sequenceName });
  const sequenceId = sequences.at(-1).id;
  const { queue } = await api.action('queue', { op: 'add', sequenceId, items: [item] });
  const state = await api.action('queue', { op: 'start', sequenceId, id: queue[0].id });
  assert.equal(state.current.sequenceId, sequenceId);
  assert.equal(state.current.sequenceName, sequenceName);
  return state;
}

function assertBlind(state, seat) {
  assert.equal(state.seat, seat);
  for (const key of ['sample', 'type', 'dilution', 'key', 'correct', 'tasks', 'history', 'result',
    'queue', 'sequences', 'sequenceId', 'sequenceName']) {
    assert.equal(Object.hasOwn(state, key), false, `工位 ${seat} 不应收到 ${key}`);
  }
  assert.ok(!JSON.stringify(state).includes(sample.sample));
  if(state.status==='finished' && state.personal){
    const {project,...rest}=state.personal;
    assert.equal(project,sequenceName);
    assert.ok(!JSON.stringify({...state,personal:rest}).includes(sequenceName));
  }else assert.ok(!JSON.stringify(state).includes(sequenceName));
}

async function playRound(api, expected, marks) {
  const { current } = await api.action('open');
  assert.equal(current.phase, 'open');
  for (const [key, value] of Object.entries(expected)) assert.equal(current[key], value, key);
  const seats = marks.flatMap((mark, i) => mark ? [i + 1] : []);
  assert.deepEqual(current.tasks.map(task => task.seat).sort(), seats);
  const needsConfidence = current.type !== 'source';

  // 模拟多人近乎同时提交，不能按网络到达顺序拼接个人阈值。
  await Promise.all(current.tasks.map(async ({ seat, key }) => {
    const panel = await api.state(seat);
    assertBlind(panel, seat);
    assert.equal(panel.status, 'open');
    assert.ok(panel.blind && panel.taskId);
    assert.equal(panel.needsConfidence, needsConfidence);
    assert.ok(Object.hasOwn(wrongBag, key));
    const mark = marks[seat - 1];
    const response = await api.vote(seat, {
      taskId: panel.taskId,
      choice: mark === '×' ? wrongBag[key] : key,
      confidence: needsConfidence ? (mark === '△' ? 'guess' : 'sure') : null,
    });
    assertBlind(response, seat);
  }));
  return (await api.state()).current;
}

test('表 E.1　6 人 × 3 次 × 3 级，收齐后选择相邻两级，结果为 109', async t => {
  const api = await lab(t);
  const rows = [
    '○△○△○××○×', '○○×○○○××○', '×○○×△○×△×',
    '△×○○×○×△○', '○○△○△△○××', '○○△×△○××○',
  ];
  const created = await begin(api, sample);
  assert.equal(created.current.phase, 'ready');
  let current = created.current;
  for (let i = 0; i < 9; i++) {
    const expected = { dilution: 10 ** (1 + Math.floor(i / 3)), round: i % 3 + 1 };
    current = await playRound(api, expected, rows.map(row => row[i]));
    assert.equal(current.phase, i === 8 ? 'finished' : 'ready');
  }
  assert.equal(current.result.value, 109);
  assert.equal(current.result.status, 'done');
  const archived = await api.action('archive');
  assert.equal(archived.current, null);
  assert.equal(archived.history.length, 1);
  assert.equal((await api.state(1)).status, 'idle');
});

test('表 E.2　每人首次答错后暂退，次轮重新加入，按人员配对得到 1122', async t => {
  const api = await lab(t);
  await begin(api, { ...sample, type: 'source', count: 4, initial: 30 });
  const errors = [[3000, 10000, 1000, 3000], [1000, 1000, 3000, 1000]];
  let current;
  for (const [i, firstWrong] of errors.entries()) {
    for (const dilution of [30, 100, 300, 1000, 3000, 10000]) {
      if (dilution > Math.max(...firstWrong)) break;
      const marks = firstWrong.map(limit => dilution < limit ? '○' : dilution === limit ? '×' : null);
      current = await playRound(api, { run: i + 1, dilution }, marks);
    }
    assert.equal(current.phase, i === 0 ? 'ready' : 'finished');
  }
  assert.equal(current.result.status, 'done');
  assert.equal(current.result.value, 1122);
  assert.equal(current.result.tests[0].pass, true);
  assert.equal(current.result.tests[0].critical, 3.182);
  assert.ok(Math.abs(current.result.tests[0].t - 1.046) < 0.001);
});

test('隔离角色和工位，拒绝缺项、冲突和过期投票，漏答不能推进', async t => {
  const api = await lab(t);
  await api.deny(0, 'create', sample);
  await api.deny(1, 'create', sample);
  await begin(api, { ...sample, type: 'fugitive' });
  await api.deny(2, 'open');
  await api.action('open');
  const panels = await Promise.all([1, 2, 3, 4, 5, 6].map(api.state));
  panels.forEach((panel, i) => assertBlind(panel, i + 1));
  const vote = { taskId: panels[0].taskId, choice: 'A', confidence: 'sure' };
  await api.deny(0, 'vote', vote);
  await api.deny(2, 'vote', vote);
  await api.deny(1, 'vote', { ...vote, choice: 'D' });
  await api.deny(1, 'vote', { ...vote, confidence: null });
  assert.equal((await api.state(1)).status, 'open');

  const first = await api.vote(1, vote);
  assert.equal(first.status, 'submitted');
  assert.ok(first.receipt);
  assert.equal((await api.vote(1, vote)).receipt, first.receipt);
  await api.deny(1, 'vote', { ...vote, choice: 'B' });
  for (const panel of panels.slice(1, 5)) {
    await api.vote(panel.seat, { ...vote, taskId: panel.taskId });
  }
  const { current } = await api.state();
  assert.equal(current.phase, 'open');
  assert.equal(current.tasks.find(task => task.seat === 1).choice, 'A');
  assert.equal(current.tasks.filter(task => task.choice).length, 5);
  await api.deny(0, 'open');
  await api.vote(6, { ...vote, taskId: panels[5].taskId });
  const next = await api.action('open');
  assert.equal(next.current.round, 2);
  assert.notEqual((await api.state(1)).taskId, vote.taskId);
  await api.deny(1, 'vote', { ...vote, choice: 'C' });
  assert.equal((await api.state(1)).status, 'open');
});

test('工位报告气袋异常后暂停，保留既有答案，补发气袋后恢复', async t => {
  const api = await lab(t);
  await begin(api, sample);
  await api.action('open');
  const [one, two, three] = await Promise.all([1, 2, 3].map(api.state));
  const vote = { taskId: one.taskId, choice: 'A', confidence: 'guess' };
  await api.vote(1, vote);
  const issue = { taskId: two.taskId, reason: '气袋破损' };
  await api.deny(3, 'issue', issue);
  await api.issue(2, issue);
  const { current } = await api.state();
  assert.equal(current.phase, 'paused');
  assert.equal(current.tasks.find(task => task.seat === 1).choice, 'A');
  await api.deny(3, 'vote', { ...vote, taskId: three.taskId });
  const replacement = { seat: 2, reason: '重新配气' };
  await api.deny(2, 'replace', replacement);
  const resumed = await api.action('replace', replacement);
  assert.equal(resumed.current.phase, 'open');
  assert.equal(resumed.current.tasks.find(task => task.seat === 1).choice, 'A');
  assert.notEqual((await api.state(2)).taskId, two.taskId);
  await api.deny(2, 'vote', { ...vote, taskId: two.taskId });
  for (let seat = 2; seat <= 6; seat++) {
    const panel = await api.state(seat);
    assert.equal(panel.status, 'open');
    await api.vote(seat, { ...vote, taskId: panel.taskId });
  }
  const next = (await api.state()).current;
  assert.equal(next.phase, 'ready');
  assert.equal(next.round, 2);
});
