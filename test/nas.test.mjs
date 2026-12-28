import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import test from 'node:test';
import { startNas } from '../nas.mjs';

const origin = 'https://hj.lab.example';
const host = new URL(origin).host;
const prefix = seat => seat ? `/seat/${seat}/` : '/admin/';
const loginForm = code => new URLSearchParams({ code });

// 用回环地址上的随机端口测试 NAS 入口，保留反向代理传递的外部 Host 和 Origin。
async function setup(t) {
  const codes = Array.from({ length: 7 }, () => randomBytes(18).toString('base64url'));
  const app = await startNas({ origin, codes, host: '127.0.0.1', port: 0, dbPath: ':memory:' });
  t.after(() => app.close());

  function send(path, { cookie, data, requestHost = host, requestOrigin = origin } = {}) {
    const headers = { Host: requestHost };
    if (cookie) headers.Cookie = cookie;
    let body;
    if (data !== undefined) {
      const form = data instanceof URLSearchParams;
      body = form ? data.toString() : JSON.stringify(data);
      headers['Content-Type'] = form ? 'application/x-www-form-urlencoded' : 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
      if (requestOrigin !== null) headers.Origin = requestOrigin;
    }
    return new Promise((resolve, reject) => {
      const req = request(app.url + path, {
        method: data === undefined ? 'GET' : 'POST', headers, signal: AbortSignal.timeout(5000),
      }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  async function login(seat) {
    const response = await send(prefix(seat) + 'login', { data: loginForm(codes[seat]) });
    assert.equal(response.status, 303);
    const cookies = response.headers['set-cookie'];
    assert.ok(cookies?.length, '成功登录应设置会话 Cookie');
    return cookies.map(value => value.split(';', 1)[0]).join('; ');
  }
  async function api(seat, cookie, path = 'state', data) {
    const response = await send(prefix(seat) + 'api/' + path, { cookie, data });
    assert.equal(response.status, 200, `${prefix(seat)}api/${path} HTTP ${response.status}`);
    return JSON.parse(response.text);
  }
  function stream(cookie) {
    return new Promise((resolve, reject) => {
      const req = request(app.url + '/admin/api/events', {
        headers: { Host: host, Cookie: cookie }, signal: AbortSignal.timeout(7000)
      }, res => {
        res.setEncoding('utf8');
        resolve(res);
      });
      req.on('error', reject);
      req.end();
    });
  }
  return { codes, send, login, api, stream };
}

function denied(response) {
  assert.ok(response.status >= 400 && response.status < 500, `应拒绝请求，实际 HTTP ${response.status}`);
}

test('NAS 入口规范化路径，未登录时显示登录表单并保护各端状态', async t => {
  const { send } = await setup(t);
  for (const [from, to] of [['/', '/admin/'], ['/seat/1', '/seat/1/'], ['/seat/6', '/seat/6/']]) {
    const redirect = await send(from);
    assert.ok([301, 302, 303, 307, 308].includes(redirect.status));
    assert.equal(new URL(redirect.headers.location, origin).href, origin + to);
  }
  for (let seat = 0; seat <= 6; seat++) {
    const page = await send(prefix(seat));
    assert.equal(page.status, 200);
    assert.match(page.text, /<form\b/i);
    assert.match(page.text, /name=["']?code\b/i);
    assert.equal((await send(prefix(seat) + 'api/state')).status, 401);
  }
});

test('判定师与嗅辨员分别登录，访问码和会话不能串用，退出后会话失效', async t => {
  const { codes, send, login, api } = await setup(t);
  denied(await send('/admin/login', { data: loginForm(codes[1]) }));
  denied(await send('/seat/1/login', { data: loginForm(codes[2]) }));
  const admin = await login(0);
  const seat1 = await login(1);
  const seat2 = await login(2);
  assert.deepEqual((await api(0, admin)).sequences, []);
  assert.equal((await api(1, seat1)).seat, 1);
  assert.equal((await api(2, seat2)).seat, 2);
  for (const [seat, cookie] of [[0, seat1], [1, admin], [2, seat1], [1, seat2]]) {
    denied(await send(prefix(seat) + 'api/state', { cookie }));
  }
  for (const [seat, cookie, script] of [[0, admin, 'app.js'], [1, seat1, 'panel.js']]) {
    const page = await send(prefix(seat), { cookie });
    assert.equal(page.status, 200);
    const src = page.text.match(/<script\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1];
    assert.ok(src, '登录后应加载应用脚本');
    const scriptUrl = new URL(src, origin + prefix(seat));
    assert.equal(scriptUrl.pathname, prefix(seat) + script);
    const asset = await send(scriptUrl.pathname, { cookie });
    assert.equal(asset.status, 200);
    assert.match(asset.headers['content-type'], /javascript/i);
  }
  assert.equal((await send('/admin/logout', { cookie: admin, data: new URLSearchParams() })).status, 303);
  assert.equal((await send('/admin/api/state', { cookie: admin })).status, 401);
  assert.equal((await api(1, seat1)).seat, 1);
});

test('拒绝错误的 Host、跨来源或缺少 Origin 的写入以及不带角色路径的接口', async t => {
  const { codes, send, login, api } = await setup(t);
  const cookie = await login(0);
  const data = { op: 'createSequence', name: '不应创建' };
  const requestHost = 'another.lab.example';
  denied(await send('/admin/api/state', { cookie, requestHost }));
  denied(await send('/admin/api/queue', { cookie, requestHost, data }));
  for (const requestOrigin of [null, 'https://another.lab.example', 'http://' + host]) {
    denied(await send('/seat/1/login', { data: loginForm(codes[1]), requestOrigin }));
    denied(await send('/admin/api/queue', { cookie, data, requestOrigin }));
  }
  denied(await send('/api/state', { cookie }));
  denied(await send('/api/queue', { cookie, data }));
  assert.deepEqual((await api(0, cookie)).sequences, []);
});

test('判定师建序列并发题，工位仅见本人的盲号，提交结果实时进入同一场实验', async t => {
  const { send, login, api } = await setup(t);
  const admin = await login(0);
  const seat1 = await login(1);
  const seat2 = await login(2);
  const name = 'NAS 联调序列';
  const sample = 'NAS-HJ-01';
  const create = { op: 'createSequence', name };
  denied(await send('/seat/1/api/queue', { cookie: seat1, data: create }));
  const { sequences } = await api(0, admin, 'queue', create);
  const sequenceId = sequences[0].id;
  const { queue } = await api(0, admin, 'queue', {
    op: 'add', sequenceId, items: [{ sample, type: 'ambient', initial: 10, count: 6, k: 1 }],
  });
  await api(0, admin, 'queue', { op: 'start', sequenceId, id: queue[0].id });
  const { current } = await api(0, admin, 'open', {});
  const task = current.tasks.find(row => row.seat === 1);
  const panel = await api(1, seat1);
  assert.equal(panel.status, 'open');
  assert.equal(panel.seat, 1);
  assert.equal(panel.blind, task.blind);
  assert.equal(panel.taskId, task.taskId);
  const vote = { taskId: panel.taskId, choice: task.key, confidence: 'guess' };
  denied(await send('/seat/2/api/vote', { cookie: seat2, data: vote }));
  const submitted = await api(1, seat1, 'vote', vote);
  assert.equal(submitted.status, 'submitted');
  assert.ok(submitted.receipt);
  for (const view of [panel, submitted, await api(1, seat1)]) {
    for (const key of ['current', 'tasks', 'key', 'correct', 'dilution', 'sample', 'queue', 'sequences', 'history', 'result']) {
      assert.equal(Object.hasOwn(view, key), false, `不应向工位返回 ${key}`);
    }
    for (const value of [sample, name, sequenceId]) assert.ok(!JSON.stringify(view).includes(value));
  }
  const updated = (await api(0, admin)).current;
  assert.equal(updated.id, current.id);
  assert.equal(updated.phase, 'open');
  assert.equal(updated.tasks.filter(row => row.choice).length, 1);
  const received = updated.tasks.find(row => row.seat === 1);
  assert.equal(received.choice, task.key);
  assert.equal(received.confidence, 'guess');
  assert.equal(received.correct, true);
  assert.equal((await api(2, seat2)).status, 'open');
});

test('六个独立登录的工位同时答题，判定师收到在线状态和汇总，退出即关闭推送', async t => {
  const { send, login, api, stream } = await setup(t);
  const seats = [1,2,3,4,5,6];
  const cookies = await Promise.all([0, ...seats].map(login));
  const judge = (path, payload) => api(0, cookies[0], path, payload);
  const channel = await stream(cookies[0]);
  assert.equal(channel.statusCode, 200);
  assert.equal(channel.headers['x-accel-buffering'], 'no');
  const states = [];
  const read = (async () => {
    let text = '';
    for await (const part of channel) {
      const blocks = (text + part).split('\n\n');
      text = blocks.pop();
      for (const block of blocks) if (block.startsWith('data: ')) states.push(JSON.parse(block.slice(6)));
    }
  })();
  const {sequences} = await judge('queue', {op:'createSequence', name:'六工位测试'});
  const sequenceId = sequences[0].id;
  const {queue} = await judge('queue', {op:'add', sequenceId, items:[{sample:'TEST-6',type:'ambient',initial:10}]});
  await judge('queue', {op:'start',sequenceId,id:queue[0].id});
  for (let round=1;round<=3;round++) {
    const {current} = await judge('open',{});
    assert.equal(current.round, round);
    const answers = await Promise.all(seats.map(async i => {
      const s = await api(i,cookies[i]);
      assert.equal(s.seat,i);
      return api(i,cookies[i],'vote',{taskId:s.taskId,choice:'A',confidence:'guess'});
    }));
    assert.equal(answers.length,6);
  }
  const result = (await judge('state')).current;
  assert.equal(result.phase,'finished');
  assert.equal(result.result.qualifier,'<');
  assert.equal(result.result.value,10);
  await send('/admin/logout',{cookie:cookies[0],data:new URLSearchParams()});
  await read;
  assert.ok(states.some(s=>s.online.every(Boolean)));
  assert.equal(states.at(-1).current.phase,'finished');
  assert.equal(states.at(-1).current.steps.flatMap(s=>s.tasks).filter(s=>s.choice).length,18);
});
