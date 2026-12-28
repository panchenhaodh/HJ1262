import assert from 'node:assert/strict';
import test from 'node:test';
import { allowLanRequest, createLanGateway } from '../lib/lan-access.mjs';

// 仅测试传入值，不绑定端口、不查询网卡、不发起网络连接。
const lanIP = '192.168.42.23';
const port = 8081;
const host = lanIP + ':' + port;
const client = '192.168.42.91';

test('允许同一 /24 的普通 IPv4 及点分十进制 IPv4-mapped 地址', () => {
  for (const address of ['192.168.42.1', client, '192.168.42.254']) {
    for (const remote of [address, '::ffff:' + address]) {
      assert.equal(allowLanRequest(remote, host, port, lanIP), true, remote);
    }
  }
});

test('拒绝网络号、广播地址、回环、相邻网段、容器网桥及外部来源', () => {
  for (const address of [
    '192.168.42.0', '192.168.42.255', '192.168.41.91', '192.168.43.91',
    '127.0.0.1', '127.0.0.2', '172.17.0.1', '172.18.0.2',
    '10.42.0.1', '0.0.0.0', '169.254.42.91', '203.0.113.7', '255.255.255.255',
  ]) {
    for (const remote of [address, '::ffff:' + address]) {
      assert.equal(allowLanRequest(remote, host, port, lanIP), false, remote);
    }
  }
});

test('拒绝原生 IPv6、缺失地址和不规范的同网段地址', () => {
  for (const remote of [
    null, undefined, '', '::1', '::', '2001:db8::1', '::192.168.42.91',
    '::ffff:192.168.42.256', '192.168.42.-1', '192.168.42.', '192.168.42.1.2',
    '192.168.42.91:1234', '192.168.42.91/24', '192.168.42.91other',
  ]) {
    assert.equal(allowLanRequest(remote, host, port, lanIP), false, String(remote));
  }
});

test('Host 必须精确匹配指定的内网 IP 和此次监听端口', () => {
  for (const header of [
    null, undefined, '', lanIP, lanIP + ':8080', lanIP + ':08081', client + ':' + port,
    '127.0.0.1:8081', 'localhost:8081', 'lab.example:8081', '[::ffff:' + lanIP + ']:8081',
    'http://' + host, host + '/', host + '.example', ' ' + host, host + ' ', host + ',' + host,
  ]) {
    assert.equal(allowLanRequest(client, header, port, lanIP), false, String(header));
  }
  assert.equal(allowLanRequest(client, host, 8086, lanIP), false);
  assert.equal(allowLanRequest(client, lanIP + ':8086', 8086, lanIP), true);
});

test('RFC 1918 三个地址段首尾子网均可用，段外即使 Host 和 /24 一致也拒绝', () => {
  for (const subnet of ['10.0.0', '10.255.255', '172.16.0', '172.31.255', '192.168.0', '192.168.255']) {
    const ip = subnet + '.1';
    assert.equal(allowLanRequest(subnet + '.2', ip + ':' + port, port, ip), true, ip);
  }
  for (const subnet of [
    '9.255.255', '11.0.0', '172.15.255', '172.32.0', '192.167.255', '192.169.0',
    '127.0.0', '100.64.0', '169.254.1', '203.0.113',
  ]) {
    const ip = subnet + '.1';
    assert.equal(allowLanRequest(subnet + '.2', ip + ':' + port, port, ip), false, ip);
  }
});

test('拒绝将网络号、广播地址或非法值配置为服务端地址', () => {
  for (const ip of [null, undefined, '', '192.168.42.0', '192.168.42.255', '192.168.42.256', '192.168.42.23/24']) {
    assert.equal(allowLanRequest(client, ip + ':' + port, port, ip), false, String(ip));
  }
});

const origin = 'http://' + host;

function fakeRequest({ remoteAddress = client, method = 'GET', headers = {} } = {}) {
  return { socket: { remoteAddress }, method, headers: { host, ...headers } };
}

async function enter(gateway, path, options) {
  const req = fakeRequest(options);
  req.url = path;
  const res = {
    statusCode: 200, headers: {}, ended: false,
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    writeHead(status, headers = {}) {
      this.statusCode = status;
      for (const [key, value] of Object.entries(headers)) this.setHeader(key, value);
    },
    end() { this.ended = true; },
  };
  const route = await gateway.enter(req, res, path);
  return { req, res, route };
}

test('单端口入口跳转到带斜杠的判定师页和六个工位页，保留原地址与端口', async () => {
  const gateway = createLanGateway(lanIP, port);
  const routes = ['/', '/admin', ...Array.from({ length: 6 }, (_, i) => '/seat/' + (i + 1))];
  for (const path of routes) {
    const { res, route } = await enter(gateway, path);
    assert.ok(!route);
    assert.ok(res.ended);
    assert.ok([301, 302, 303, 307, 308].includes(res.statusCode));
    const expected = path === '/' ? '/admin/' : path + '/';
    assert.equal(new URL(res.headers.location, origin + path).href, origin + expected);
  }
});

test('单端口按角色去掉入口前缀，保留页面、脚本、状态与实时事件路径', async () => {
  const gateway = createLanGateway(lanIP, port);
  for (let seat = 0; seat <= 6; seat++) {
    const base = seat ? '/seat/' + seat : '/admin';
    for (const path of ['/', seat ? '/panel.js' : '/app.js', '/api/state', '/api/events']) {
      const { req, res, route } = await enter(gateway, base + path, { remoteAddress: '::ffff:' + client });
      assert.equal(res.ended, false);
      assert.deepEqual(route, { seat, path });
      assert.equal(gateway.authorized(req, seat), true);
    }
  }
  for (const path of ['/api/state', '/seat/', '/seat/0/', '/seat/7/', '/seat/10/', '/administrator/']) {
    await assert.rejects(enter(gateway, path), { status: 404 });
  }
});

test('单端口向判定师和工位提交时须携带同源 Origin', async () => {
  const gateway = createLanGateway(lanIP, port);
  for (const [seat, base, path] of [[0, '/admin', '/api/queue'], [3, '/seat/3', '/api/vote']]) {
    const { route } = await enter(gateway, base + path, { method: 'POST', headers: { origin } });
    assert.deepEqual(route, { seat, path });
    for (const wrong of [undefined, 'null', 'https://' + host, 'http://' + lanIP, 'http://' + lanIP + ':8082']) {
      const headers = wrong === undefined ? {} : { origin: wrong };
      await assert.rejects(enter(gateway, base + path, { method: 'POST', headers }), { status: 403 });
    }
  }
});

test('单端口按实际连接来源和 Host 控制访问，转发头不能替代来源校验', async () => {
  const gateway = createLanGateway(lanIP, port);
  const forwarded = { 'x-forwarded-for': client, 'x-real-ip': client };
  for (const options of [
    { remoteAddress: '172.17.0.1', headers: forwarded },
    { remoteAddress: '192.168.43.58' },
    { remoteAddress: '::ffff:203.0.113.9' },
    { headers: { host: 'localhost:' + port } },
    { headers: { host: lanIP + ':8082' } },
  ]) {
    for (const path of ['/', '/admin/api/state', '/seat/1/api/events']) {
      await assert.rejects(enter(gateway, path, options), { status: 403 });
    }
    assert.equal(gateway.authorized(fakeRequest(options), 1), false);
  }
});
