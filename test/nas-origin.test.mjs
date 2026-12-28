import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import test from 'node:test';
import { startNas } from '../nas.mjs';

// 外部地址只用于模拟浏览器解析 URL 和设置请求头，所有连接均指向临时本机进程。
async function proxy(t, origin) {
  const codes = Array.from({ length: 7 }, () => randomBytes(18).toString('base64url'));
  const app = await startNas({ origin, codes, host: '127.0.0.1', port: 0, dbPath: ':memory:' });
  t.after(() => app.close());
  const site = new URL(origin);

  async function send(url, { cookie, data, headers = {}, status = 200, stream = false } = {}) {
    const target = new URL(url, site);
    assert.equal(target.origin, origin);
    const fields = { Host: site.host };
    if (cookie) fields.Cookie = cookie;
    let body;
    if (data !== undefined) {
      const form = data instanceof URLSearchParams;
      fields.Origin = origin;
      fields['Content-Type'] = form ? 'application/x-www-form-urlencoded' : 'application/json';
      body = form ? data.toString() : JSON.stringify(data);
    }
    const response = await new Promise((resolve, reject) => {
      const req = request(app.url + target.pathname + target.search, {
        method: data === undefined ? 'GET' : 'POST', headers: { ...fields, ...headers },
        signal: AbortSignal.timeout(6000),
      }, resolve);
      req.on('error', reject);
      req.end(body);
    });
    assert.equal(response.statusCode, status, target.href);
    if (stream) return response;
    return { headers: response.headers, body: await text(response) };
  }

  async function login(seat) {
    const base = new URL(seat ? '/seat/' + seat + '/' : '/admin/', site);
    const redirect = await send(seat ? base.pathname.slice(0, -1) : '/', { status: 303 });
    assert.equal(new URL(redirect.headers.location, site).href, base.href);
    const page = await send(base);
    const action = page.body.match(/<form\b[^>]*action="([^"]+)"/i)?.[1];
    assert.ok(action);
    const endpoint = new URL(action, base);
    assert.equal(endpoint.href, base.href + 'login');
    const response = await send(endpoint, { data: new URLSearchParams({ code: codes[seat] }), status: 303 });
    assert.equal(new URL(response.headers.location, endpoint).href, base.href);
    const [setCookie] = response.headers['set-cookie'];
    assert.ok(setCookie.split('; ').includes('Path=' + base.pathname));
    assert.match(setCookie, /;\s*Secure(?:;|$)/i);
    const cookie = setCookie.split(';')[0];
    const get = (ref, options) => send(new URL(ref, base), { cookie, ...options });
    const api = async (path, data) => JSON.parse((await get('./api/' + path, { data })).body);
    return { base, get, api };
  }
  return { site, send, login };
}

async function verifyAssets(client, expected) {
  const { base, get } = client;
  const page = await get('./');
  const refs = [...page.body.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/gi)];
  const found = new Set();
  // 与浏览器一致，模块依赖相对于引用方脚本解析，背景图相对于样式表解析。
  async function visit(parent, ref) {
    const url = new URL(ref, parent);
    assert.ok(url.href.startsWith(base.href), url.href);
    const file = url.pathname.slice(base.pathname.length);
    if (found.has(file)) return;
    found.add(file);
    const asset = await get(url);
    assert.ok(asset.body.length > 0);
    const type = asset.headers['content-type'];
    if (file.endsWith('.js') || file.endsWith('.mjs')) {
      assert.match(type, /javascript/);
      for (const [, dep] of asset.body.matchAll(/^import\s+.*?\bfrom\s+['"]([^'"]+)['"]/gm)) {
        await visit(url, dep);
      }
    } else if (file.endsWith('.css')) {
      assert.match(type, /text\/css/);
      for (const [, dep] of asset.body.matchAll(/url\(['"]?([^'")]+\.svg)['"]?\)/g)) await visit(url, dep);
    } else if (file.endsWith('.svg')) assert.match(type, /image\/svg\+xml/);
  }
  for (const [, ref] of refs) await visit(base, ref);
  for (const file of expected) assert.ok(found.has(file), '未加载 ' + file);
  const logout = page.body.match(/<form\b[^>]*id="logout"[^>]*action="([^"]+)"/i)?.[1];
  assert.equal(new URL(logout, base).href, base.href + 'logout');
}

for (const origin of ['https://hj1262.lab.example', 'https://hj1262.lab.example:8443']) {
  test('NAS 代理保留站点来源与端口，登录、资源及事件推送 ' + origin, async t => {
    const { login, site, send } = await proxy(t, origin);
    const admin = await login(0);
    const panel = await login(6);
    await verifyAssets(admin, ['app.js', 'app.css', 'sequence.js', 'sequence.css', 'import.mjs', 'air.svg']);
    await verifyAssets(panel, ['panel.js', 'panel.css']);
    if (site.port) {
      await send('/', { headers: { Host: site.hostname }, status: 403 });
      await admin.get('./api/queue', {
        data: { op: 'createSequence', name: '错误来源' },
        headers: { Origin: 'https://' + site.hostname }, status: 403,
      });
    } else {
      await admin.get('./api/state', { headers: { Host: site.hostname + ':443' } });
    }
    const channel = await admin.get('./api/events', { stream: true });
    assert.match(channel.headers['content-type'], /text\/event-stream/);
    assert.equal(channel.headers['x-accel-buffering'], 'no');
    const lines = createInterface({ input: channel, crlfDelay: Infinity })[Symbol.asyncIterator]();
    async function nextState() {
      for (;;) {
        const { value, done } = await lines.next();
        assert.equal(done, false, 'SSE 意外断开');
        if (value.startsWith('data:')) return JSON.parse(value.slice(5));
      }
    }
    assert.deepEqual((await nextState()).sequences, []);
    const sequence = await admin.api('queue', { op: 'createSequence', name: '代理联调' });
    assert.deepEqual((await nextState()).sequences, sequence.sequences);
    const state = await panel.api('state');
    assert.equal(state.seat, 6);
    assert.equal((await nextState()).online[5], true);
    channel.destroy();
    for (const client of [admin, panel]) {
      const result = await client.get('./logout', { data: new URLSearchParams(), status: 303 });
      assert.equal(new URL(result.headers.location, client.base).href, client.base.href);
      await client.get('./api/state', { status: 401 });
    }
  });
}
