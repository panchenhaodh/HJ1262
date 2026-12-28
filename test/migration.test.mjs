import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { create, operate } from '../lib/experiment.mjs';
import { start } from '../server.mjs';

// 直接写入旧表，避免新建序列的代码提前补齐 sequenceId 而跳过迁移逻辑。
function seedLegacyDatabase(dbPath) {
  const row = (sample, type, point) => ({
    id: randomUUID(), sample, type, point, sampledAt: new Date().toISOString(),
    initial: type === 'source' ? 30 : 10, count: type === 'source' ? 4 : 6, k: 1,
    phase: 'pending', experimentId: null,
  });
  const queue = [
    row('OLD-001', 'ambient', '厂区东侧'),
    row('OLD-002', 'source', '一号排气筒'),
    row('OLD-003', 'fugitive', '南侧厂界'),
  ];
  const current = create(queue[0]);
  delete current.sequenceId;
  delete current.sequenceName;
  current.queueId = queue[0].id;
  queue[0].phase = 'active';
  queue[0].experimentId = current.id;
  operate(current, 'open', {}, 0);
  operate(current, 'vote', { taskId: current.tasks[0].taskId, choice: 'B', confidence: 'guess' }, 1);

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE sequence (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER, data TEXT);
      CREATE TABLE experiments (id TEXT PRIMARY KEY, data TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
    `);
    db.prepare('INSERT INTO sequence VALUES (1, 7, ?)').run(JSON.stringify(queue));
    db.prepare('INSERT INTO experiments VALUES (?, ?, 0)').run(current.id, JSON.stringify(current));
  } finally {
    db.close();
  }
  return { queue, current };
}

test('旧版未分组队列只迁移一次，保留在测答案，终止归档后可从同一序列启动下一件', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'hj1262-migration-'));
  const dbPath = join(folder, 'legacy.sqlite');
  t.after(() => {
    for (const suffix of ['', '-shm', '-wal', '-journal']) {
      if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
    }
    rmdirSync(folder);
  });
  const { queue, current } = seedLegacyDatabase(dbPath);
  const [first, second, third] = queue;

  async function session(fn) {
    const app = await start({ port: 0, dbPath });
    try {
      return await fn(async (path, body) => {
        const response = await fetch(app.urls[0] + '/api/' + path, {
          signal: AbortSignal.timeout(5000),
          ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        });
        const data = await response.json();
        assert.equal(response.status, 200, path + ' ' + (data.error ?? ''));
        return data;
      });
    } finally {
      await app.close();
    }
  }

  const migrated = await session(api => api('state'));
  assert.equal(migrated.sequences.length, 1);
  const [sequence] = migrated.sequences;
  assert.ok(sequence.id && sequence.name && Number.isFinite(Date.parse(sequence.createdAt)));
  assert.deepEqual(migrated.queue.map(row => row.id), queue.map(row => row.id));
  for (const [index, oldRow] of queue.entries()) {
    const actual = migrated.queue[index];
    assert.equal(actual.sequenceId, sequence.id);
    for (const [key, value] of Object.entries(oldRow)) assert.equal(actual[key], value, key);
  }
  assert.equal(migrated.current.id, current.id);
  assert.equal(migrated.current.queueId, first.id);
  assert.equal(migrated.current.sequenceId, sequence.id);
  assert.equal(migrated.current.sequenceName, sequence.name);
  assert.equal(migrated.current.phase, 'open');
  assert.deepEqual(migrated.current.tasks, current.tasks);

  // 在任何变更前重启，确认序列身份已经保存，不依赖后续操作写回。
  await session(async api => {
    const restored = await api('state');
    assert.deepEqual(restored.sequences, migrated.sequences);
    assert.deepEqual(restored.queue, migrated.queue);
    assert.equal(restored.current.sequenceId, sequence.id);
    assert.equal(restored.current.sequenceName, sequence.name);
    assert.deepEqual(restored.current.tasks, current.tasks);
    const stopped = await api('stop', { id: current.id, reason: '迁移后终止测试' });
    assert.equal(stopped.current.phase, 'stopped');
    const archived = await api('archive', { id: current.id });
    assert.equal(archived.current, null);
  });

  await session(async api => {
    const restored = await api('state');
    assert.deepEqual(restored.sequences, migrated.sequences);
    assert.equal(restored.current, null);
    assert.equal(restored.history[0].id, current.id);
    assert.equal(restored.queue.find(row => row.id === first.id).phase, 'stopped');
    const record = await api('records/' + current.id);
    assert.equal(record.result.reason, '迁移后终止测试');
    assert.equal(record.sequenceId, sequence.id);
    assert.deepEqual(record.tasks, current.tasks);

    const started = await api('queue', { op: 'start', id: second.id, sequenceId: sequence.id });
    assert.equal(started.current.phase, 'ready');
    assert.equal(started.current.queueId, second.id);
    assert.equal(started.current.sample, second.sample);
    assert.equal(started.current.sequenceId, sequence.id);
    assert.equal(started.current.sequenceName, sequence.name);
    assert.equal(started.queue.find(row => row.id === second.id).experimentId, started.current.id);
    assert.equal(started.queue.find(row => row.id === third.id).phase, 'pending');
  });
});
