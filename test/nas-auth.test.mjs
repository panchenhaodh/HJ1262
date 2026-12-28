import assert from 'node:assert/strict';
import test from 'node:test';
import { ServerResponse } from 'node:http';
import { makeAuth } from '../lib/nas-auth.mjs';

// 固定的测试占位符，仅用于进程内断言。
const codes = Array.from({ length: 7 }, (_, i) => 'test_fixture_00' + i);
const request = (cookie, remoteAddress = '192.0.2.1') => ({
  headers: { cookie }, socket: { remoteAddress },
});
const response = () => new ServerResponse({ method: 'POST' });
function signIn(auth, seat, req = request()) {
  const res = response();
  assert.equal(auth.login(req, res, seat, codes[seat]), true);
  assert.equal(res.writableEnded, false);
  const [cookie, ...attrs] = res.getHeader('Set-Cookie').split('; ');
  assert.ok(!cookie.includes(codes[seat]));
  return { cookie, attrs, name: cookie.split('=')[0] };
}

test('拒绝缺少、重复、短码及非法字符，错误不含配置内容', () => {
  const badValues = [null, 123, 'x'.repeat(15), codes[0], codes[1] + ' ', codes[1] + '\n', codes[1] + '汉'];
  for (const bad of [null, Array(7), codes.slice(0, 6), [...codes, 'extra'], ...badValues.map(x => codes.with(1, x))]) {
    assert.throws(() => makeAuth(bad), error => /访问码/.test(error.message) && !error.message.includes('test_fixture'));
  }
  assert.throws(() => makeAuth(codes, 'false'), TypeError);
  assert.doesNotThrow(() => makeAuth(codes.map(code => code + '-ABC')));
});

test('七个角色的 Cookie 各自限定路径，不能重命名跨工位使用', () => {
  const auth = makeAuth(codes);
  const names = new Set();
  const admin = signIn(auth, 0);
  for (const seat of codes.keys()) {
    const { cookie, attrs, name } = seat ? signIn(auth, seat) : admin;
    names.add(name);
    assert.ok(attrs.includes(seat === 0 ? 'Path=/admin/' : 'Path=/seat/' + seat + '/'));
    for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Max-Age=28800']) assert.ok(attrs.includes(flag));
    assert.equal(auth.authorized(request('other=1; ' + cookie + '; last=2'), seat), true);
    assert.equal(auth.authorized(request(cookie), (seat + 1) % 7), false);
    assert.equal(auth.authorized(request(cookie + '; ' + cookie), seat), false);
    if (seat) assert.equal(auth.authorized(request(cookie.replace(name, admin.name)), 0), false);
  }
  assert.equal(names.size, 7);
  const local = signIn(makeAuth(codes, false), 1);
  assert.ok(!local.attrs.includes('Secure') && local.attrs.includes('HttpOnly'));
});

test('错误口令和未知工位不写 Cookie，不结束响应', () => {
  const auth = makeAuth(codes);
  for (const [seat, code] of [[0, codes[1]], [1, codes[0]], [0, null], [0, {}], ['0', codes[0]], [-1, ''], [7, '']]) {
    const res = response();
    assert.equal(auth.login(request(), res, seat, code), false);
    assert.equal(res.hasHeader('Set-Cookie'), false);
    assert.equal(res.writableEnded, false);
    assert.equal(auth.authorized(request(), seat), false);
  }
});

test('重新登录轮换令牌，退出仅撤销本会话，重建实例后旧会话失效', () => {
  const auth = makeAuth(codes);
  const one = signIn(auth, 2);
  const other = signIn(auth, 2);
  const fresh = signIn(auth, 2, request(one.cookie));
  assert.ok(fresh.cookie !== one.cookie);
  assert.equal(auth.authorized(request(one.cookie), 2), false);
  assert.equal(auth.authorized(request(fresh.cookie), 2), true);
  const res = response();
  auth.logout(request(fresh.cookie), res, 2);
  const cleared = res.getHeader('Set-Cookie').split('; ');
  assert.equal(cleared[0], fresh.name + '=');
  assert.ok(cleared.includes('Max-Age=0') && cleared.includes('Path=/seat/2/'));
  assert.equal(auth.authorized(request(fresh.cookie), 2), false);
  assert.equal(auth.authorized(request(other.cookie), 2), true);
  assert.equal(makeAuth(codes).authorized(request(other.cookie), 2), false);
});

test('限制每个工位的会话数，访问不会延长 8 小时的过期时间', t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const auth = makeAuth(codes);
  const cookies = Array.from({ length: 17 }, () => signIn(auth, 3).cookie);
  assert.equal(auth.authorized(request(cookies[0]), 3), false);
  now += 8 * 3600 * 1000 - 1;
  assert.equal(auth.authorized(request(cookies[1]), 3), true);
  now++;
  assert.equal(auth.authorized(request(cookies[1]), 3), false);
  assert.equal(auth.authorized(request(cookies.at(-1)), 3), false);
});

test('限制同一地址和同一工位的失败次数，其他工位可用，窗口结束后恢复', t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const auth = makeAuth(codes);
  const req = request();
  for (let i = 0; i < 6; i++) assert.equal(auth.login(req, response(), 4, codes[0]), false);
  assert.equal(auth.login(req, response(), 4, codes[4]), false);
  assert.equal(auth.login(req, response(), 5, codes[5]), true);
  const other = request(undefined, '192.0.2.2');
  assert.equal(auth.login(other, response(), 4, codes[4]), true);
  for (let i = 0; i < 24; i++) {
    assert.equal(auth.login(request(undefined, '192.0.2.' + (i + 3)), response(), 4, codes[0]), false);
  }
  assert.equal(auth.login(other, response(), 4, codes[4]), false);
  now += 60_000;
  assert.equal(auth.login(req, response(), 4, codes[4]), true);
});
