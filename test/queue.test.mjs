import assert from 'node:assert/strict';
import test from 'node:test';
import { start } from '../server.mjs';

const first = { sample: 'Q-001', type: 'ambient', initial: 10, count: 6, k: 1 };
const second = { ...first, sample: 'Q-002', type: 'fugitive', point: '东侧厂界' };
const third = { sample: 'Q-003', type: 'source', initial: 30, count: 4, k: 2 };
const add = (...items) => ({ op: 'add', items });
const createSequence = name => ({ op: 'createSequence', name });
const pendingIds = state => state.queue.filter(row => row.phase === 'pending').map(row => row.id);
const rowById = (state, id) => state.queue.find(row => row.id === id);

async function lab(t) {
  const app = await start({ port: 0, host: '127.0.0.1', dbPath: ':memory:' });
  t.after(() => app.close());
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
    const detail = `工位 ${seat} /api/${path} ${data?.op ?? ''} HTTP ${response.status} ${body.slice(0, 350)}`;
    if (denied) {
      assert.ok(response.status >= 400 && response.status < 500, detail);
      return response.status;
    }
    assert.ok(response.ok, detail);
    return JSON.parse(body);
  }
  return {
    state: (seat = 0) => request(seat, 'state'),
    queue: body => request(0, 'queue', body),
    deny: (body, seat = 0) => request(seat, 'queue', body, true),
    action: (path, data = {}) => request(0, path, data),
    record: id => request(0, 'records/' + id),
    vote: (seat, data) => request(seat, 'vote', data),
  };
}

async function inNewSequence(api, name = '厂界及排放口监测') {
  const { sequences } = await api.queue(createSequence(name));
  const { id: sequenceId } = sequences.at(-1);
  return {
    ...api, sequenceId,
    queue: body => api.queue({ ...body, sequenceId }),
    deny: (body, seat) => api.deny({ ...body, sequenceId }, seat),
  };
}

test('先建有唯一名称的空序列，再在指定序列内管理样品', async t => {
  const api = await lab(t);
  const empty = await api.state();
  assert.deepEqual(empty.sequences, []);
  assert.deepEqual(empty.queue, []);
  await api.deny(add(first));
  await api.deny({ ...add(first), sequenceId: 'nonexistent' });
  await api.deny(createSequence());
  await api.deny(createSequence('   '));
  await api.deny(createSequence('未授权的序列'), 1);
  const initial = await api.queue(createSequence('上午样品'));
  assert.equal(initial.sequences.length, 1);
  assert.deepEqual(initial.queue, []);
  const [sequence] = initial.sequences;
  assert.ok(sequence.id);
  assert.equal(sequence.name, '上午样品');
  assert.ok(Number.isFinite(Date.parse(sequence.createdAt)));
  await api.deny(createSequence(sequence.name));
  const added = await api.queue({ ...add(first, second), sequenceId: sequence.id });
  assert.ok(added.queue.every(row => row.sequenceId === sequence.id));
  const id = added.queue[0].id;
  for (const body of [
    add(third), { op: 'edit', id, item: third }, { op: 'start', id },
    { op: 'move', id, to: 1 }, { op: 'remove', id }, { op: 'clearDone' },
  ]) await api.deny(body);
  const final = await api.state();
  assert.deepEqual(final.sequences, initial.sequences);
  assert.deepEqual(final.queue, added.queue);
  assert.equal(final.current, null);
});

test('未使用的空序列可移除，首次进入嗅辨后名称锁定并可追溯', async t => {
  const api = await lab(t);
  const group = await inNewSequence(api, '未命名序列');
  const extra = await inNewSequence(api, '空序列');
  await group.deny({op:'renameSequence',name:'空序列'});
  const cleaned = await extra.queue({op:'removeSequence'});
  assert.deepEqual(cleaned.sequences.map(s=>s.id), [group.sequenceId]);
  await extra.deny(add(first));
  const row = (await group.queue(add(first))).queue[0];
  await group.deny({op:'removeSequence'});
  const named = await group.queue({op:'renameSequence',name:'上午监测'});
  assert.equal(named.sequences[0].name, '上午监测');
  const {current} = await group.queue({op:'start',id:row.id});
  assert.equal(current.sequenceName,'上午监测');
  await group.deny({op:'renameSequence',name:'下午监测'});
  await api.action('stop',{reason:'序列测试'});
  await api.action('archive');
  await group.queue({op:'clearDone'});
  await group.deny({op:'renameSequence',name:'下午监测'});
  await group.deny({op:'removeSequence'});
  assert.equal((await api.record(current.id)).sequenceName,'上午监测');
});

test('不同序列按各自的待测顺序移动，不能跨序列编辑、调整、删除或启动', async t => {
  const api = await lab(t);
  const am = await inNewSequence(api, '上午');
  const pm = await inNewSequence(api, '下午');
  const localIds = (state, seq) => state.queue
    .filter(row => row.phase === 'pending' && row.sequenceId === seq.sequenceId).map(row => row.id);
  await am.queue(add(first, second));
  const both = await pm.queue(add(third, { ...first, sample: 'Q-004' }, { ...first, sample: 'Q-005' }));
  const [a, b] = localIds(both, am);
  const [c, d, e] = localIds(both, pm);
  assert.deepEqual(both.sequences.map(seq => seq.name), ['上午', '下午']);
  assert.notEqual(am.sequenceId, pm.sequenceId);
  assert.equal(new Set([a, b, c, d, e]).size, 5);
  for (const body of [
    { op: 'edit', id: d, item: { ...first, sample: 'Q-006' } },
    { op: 'move', id: d, to: 0 }, { op: 'remove', id: d }, { op: 'start', id: d },
  ]) await am.deny(body);
  assert.deepEqual((await api.state()).queue, both.queue);
  const moved = await pm.queue({ op: 'move', id: c, to: 1 });
  assert.deepEqual(localIds(moved, pm), [d, c, e]);
  assert.deepEqual(localIds(moved, am), [a, b]);
});

test('跨序列同时只运行一个实验，清理本序列不影响其他序列或原始记录', async t => {
  const api = await lab(t);
  const am = await inNewSequence(api, '第一组');
  const pm = await inNewSequence(api, '第二组');
  const [a] = pendingIds(await am.queue(add(first)));
  const both = await pm.queue(add(second, third));
  const [b, c] = both.queue.filter(row => row.sequenceId === pm.sequenceId).map(row => row.id);
  const aStart = await am.queue({ op: 'start', id: a });
  assert.equal(aStart.current.sequenceId, am.sequenceId);
  assert.equal(aStart.current.sequenceName, '第一组');
  await pm.deny({ op: 'start', id: b });
  assert.equal((await api.state()).current.id, aStart.current.id);
  await api.action('stop', { reason: '第一组结束' });
  await api.action('archive');
  const bStart = await pm.queue({ op: 'start', id: b });
  await api.action('stop', { reason: '第二组结束' });
  const archived = await api.action('archive');
  const cleared = await am.queue({ op: 'clearDone' });
  assert.equal(rowById(cleared, a), undefined);
  assert.deepEqual(rowById(cleared, b), rowById(archived, b));
  assert.deepEqual(rowById(cleared, c), rowById(archived, c));
  assert.deepEqual(cleared.sequences, both.sequences);
  assert.deepEqual(cleared.history, archived.history);
  for (const [id, sequence] of [[aStart.current.id, both.sequences[0]], [bStart.current.id, both.sequences[1]]]) {
    const record = await api.record(id);
    assert.equal(record.sequenceId, sequence.id);
    assert.equal(record.sequenceName, sequence.name);
  }
});

test('序列按批次导入，待测项可移动、整行修改和移除，过期请求返回 409', async t => {
  const api = await inNewSequence(await lab(t));
  const initial = await api.queue(add(first, second, third));
  assert.deepEqual(initial.queue.map(row => row.sample), ['Q-001', 'Q-002', 'Q-003']);
  assert.ok(initial.queue.every(row => row.phase === 'pending' && row.experimentId === null));
  const [a, b, c] = pendingIds(initial);
  assert.equal(new Set([a, b, c]).size, 3);
  assert.notEqual(initial.queueRevision, undefined);
  const moved = await api.queue({ op: 'move', id: c, to: 0, queueRevision: initial.queueRevision });
  assert.deepEqual(pendingIds(moved), [c, a, b]);
  assert.notEqual(moved.queueRevision, initial.queueRevision);
  const stale = { op: 'remove', id: a, queueRevision: initial.queueRevision };
  assert.equal(await api.deny(stale), 409);
  assert.deepEqual((await api.state()).queue, moved.queue);

  const item = { ...third, sample: 'Q-002-R', point: '排口 2', count: 5, initial: 300, k: 5,
    sampledAt: new Date(Date.now() - 60000).toISOString() };
  const edited = await api.queue({ op: 'edit', id: b, item });
  assert.deepEqual(pendingIds(edited), [c, a, b]);
  const row = rowById(edited, b);
  for (const key of Object.keys(item)) assert.equal(row[key], item[key], key);
  const removed = await api.queue({ op: 'remove', id: a });
  assert.deepEqual(pendingIds(removed), [c, b]);
  assert.equal(rowById(removed, a), undefined);
  assert.deepEqual((await api.state()).queue, removed.queue);
});

test('遇到重复编号或无效行时整批拒绝，编辑也不能和待测编号冲突', async t => {
  const api = await inNewSequence(await lab(t));
  const initial = await api.queue(add(first, second));
  const [, b] = pendingIds(initial);
  for (const invalid of [
    add(third, third),
    add(third, first),
    add(third, { ...first, sample: 'Q-004', count: 4 }),
    { op: 'edit', id: b, item: first },
  ]) {
    await api.deny(invalid);
    const state = await api.state();
    assert.deepEqual(state.queue, initial.queue);
    assert.equal(state.queueRevision, initial.queueRevision);
    assert.equal(state.current, null);
  }
});

test('选中非首行启动，锁定进行中任务，终止归档后清理序列不删除原始记录', async t => {
  const api = await inNewSequence(await lab(t));
  const created = await api.queue(add(first, second, third));
  const [a, b, c] = pendingIds(created);
  const started = await api.queue({ op: 'start', id: b });
  assert.equal(started.current.sample, second.sample);
  assert.equal(started.current.phase, 'ready');
  assert.equal(rowById(started, b).phase, 'active');
  const experimentId = started.current.id;
  assert.equal(rowById(started, b).experimentId, experimentId);
  await api.deny({ op: 'start', id: c });
  await api.deny({ op: 'remove', id: b });
  await api.deny({ op: 'edit', id: b, item: { ...second, sample: 'Q-009' } });
  await api.deny(add(second));
  assert.equal((await api.state()).current.id, experimentId);
  await api.action('stop', { reason: '试样破损，终止本次联调' });
  const archived = await api.action('archive');
  assert.equal(archived.current, null);
  assert.equal(rowById(archived, b).phase, 'stopped');
  assert.equal(rowById(archived, b).experimentId, experimentId);
  assert.deepEqual(pendingIds(archived), [a, c]);
  await api.deny({ op: 'start', id: b });
  const moved = await api.queue({ op: 'move', id: c, to: 0 });
  assert.deepEqual(pendingIds(moved), [c, a]);
  const original = await api.record(experimentId);
  assert.equal(original.phase, 'stopped');
  const cleaned = await api.queue({ op: 'clearDone' });
  assert.deepEqual(cleaned.queue.map(row => row.id), [c, a]);
  assert.deepEqual(cleaned.history, archived.history);
  assert.deepEqual(await api.record(experimentId), original);
});

test('嗅辨员端不能管理序列，待测、进行中和已归档的编号与点位均不外泄', async t => {
  const api = await inNewSequence(await lab(t));
  const initial = await api.queue(add(first, second));
  const [a] = pendingIds(initial);
  await api.deny(add(third), 1);
  await api.deny({ op: 'start', id: a }, 2);
  await api.deny({ op: 'remove', id: a }, 3);
  assert.deepEqual((await api.state()).queue, initial.queue);
  async function checkPanel(seat) {
    const state = await api.state(seat);
    for (const key of ['queue', 'queueRevision', 'sequences', 'sequenceId', 'sequenceName', 'history', 'current']) {
      assert.equal(Object.hasOwn(state, key), false, key);
    }
    for (const field of [first.sample, second.sample, second.point, a, api.sequenceId, initial.sequences[0].name]) {
      assert.ok(!JSON.stringify(state).includes(field));
    }
  }
  await checkPanel(1);
  await api.queue({ op: 'start', id: a });
  await api.action('open');
  await checkPanel(4);
  await api.action('stop', { reason: '验证各工位权限' });
  await api.action('archive');
  await checkPanel(6);
});

test('正常完成和待复核两种归档状态分别关联实验，清理后都能从历史读取', async t => {
  const api = await inNewSequence(await lab(t));
  const created = await api.queue(add(first, third, second));
  const [a, c, b] = pendingIds(created);
  const records = [];
  // 环境空气在 10 倍连续三轮均误判，固定源首级误判触发技术复核。
  for (const [id, rounds, expected] of [[a, 3, 'finished'], [c, 1, 'review']]) {
    const { current } = await api.queue({ op: 'start', id });
    for (let round = 0; round < rounds; round++) {
      const opened = await api.action('open');
      for (const { seat, key } of opened.current.tasks) {
        const panel = await api.state(seat);
        await api.vote(seat, {
          taskId: panel.taskId, choice: key === 'A' ? 'B' : 'A',
          confidence: panel.needsConfidence ? 'sure' : null,
        });
      }
    }
    assert.equal((await api.state()).current.phase, expected);
    const archived = await api.action('archive');
    const row = rowById(archived, id);
    assert.equal(row.phase, expected);
    assert.equal(row.experimentId, current.id);
    records.push([current.id, expected]);
  }
  const cleared = await api.queue({ op: 'clearDone' });
  assert.deepEqual(cleared.queue.map(row => row.id), [b]);
  assert.equal(cleared.history.length, 2);
  for (const [id, phase] of records) assert.equal((await api.record(id)).phase, phase);
});
