import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const SESSION_SECONDS = 8 * 60 * 60;
const MAX_SESSIONS = 16;
const WINDOW_MS = 60_000;
const FAILURES_PER_ADDRESS = 6;
const FAILURES_PER_SEAT = 30;

const digest = value => createHash('sha256').update(value).digest();
const validCode = code => typeof code === 'string' && code.length >= 16 && !/[^a-zA-Z0-9_-]/.test(code);

// 同名 Cookie 可能来自不同路径，无法可靠指认时要求重新登录。
function sessionKey(req, name) {
  const header = req.headers?.cookie;
  if (typeof header !== 'string') return null;
  let token;
  for (const part of header.split(';')) {
    const field = part.trim();
    if (!field.startsWith(name + '=')) continue;
    if (token !== undefined) return null;
    token = field.slice(name.length + 1);
  }
  if (token?.length !== 43 || /[^a-zA-Z0-9_-]/.test(token)) return null;
  return digest(token).toString('hex');
}

export function makeAuth(codes, secure = true) {
  if (!Array.isArray(codes) || codes.length !== 7 || !Array.from(codes).every(validCode) ||
      new Set(codes).size !== 7) {
    throw new Error('请配置 7 个互不相同的访问码，每个至少 16 位，仅允许英文字母、数字、下划线和短横线');
  }
  if (typeof secure !== 'boolean') throw new TypeError('请检查安全 Cookie 配置');
  return buildAuth(codes.map(digest), secure, validCode);
}

// An isolated test site is given only the fingerprints of seven 24-byte random
// values encoded as unpadded base64url. Hash the exact text from the login form.
export function makeHashAuth(codeHashes) {
  return hashAuth(codeHashes, true);
}

export function makeHttpSimulationAuth(codeHashes) {
  return hashAuth(codeHashes, false);
}

function hashAuth(codeHashes, secure) {
  if (!Array.isArray(codeHashes) || codeHashes.length !== 7 ||
      !Array.from(codeHashes).every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) ||
      new Set(codeHashes).size !== 7) {
    throw new Error('临时站点需要 7 个互不相同的 SHA-256 访问码摘要');
  }
  const digests = codeHashes.map(value => Buffer.from(value, 'hex'));
  return buildAuth(digests, secure, code => validCode(code) && code.length === 32);
}

function buildAuth(digests, secure, accepts) {
  const seats = digests.map((expected, seat) => ({
    name: (secure ? '__Secure-' : '') + 'hj1262_' + seat,
    path: seat === 0 ? '/admin/' : '/seat/' + seat + '/',
    expected,
    sessions: new Map(),
    failures: [],
  }));
  const lookup = seat => Number.isInteger(seat) && seat >= 0 && seat < seats.length ? seats[seat] : null;

  function writeCookie(res, entry, token) {
    const age = token ? SESSION_SECONDS : 0;
    const attrs = `Path=${entry.path}; Max-Age=${age}; HttpOnly; SameSite=Strict`;
    res.setHeader('Set-Cookie', `${entry.name}=${token}; ${attrs}${secure ? '; Secure' : ''}`);
  }

  function authorized(req, seat) {
    const entry = lookup(seat);
    if (!entry) return false;
    const key = sessionKey(req, entry.name);
    const expires = entry.sessions.get(key);
    if (expires === undefined) return false;
    if (expires > Date.now()) return true;
    entry.sessions.delete(key);
    return false;
  }

  function login(req, res, seat, code) {
    const entry = lookup(seat);
    if (!entry) return false;
    const now = Date.now();
    // 不信任请求自带的转发地址。每个工位的失败队列也有固定上限。
    const address = req.socket?.remoteAddress ?? '';
    entry.failures = entry.failures.filter(item => now - item.time < WINDOW_MS);
    if (entry.failures.length >= FAILURES_PER_SEAT ||
        entry.failures.filter(item => item.address === address).length >= FAILURES_PER_ADDRESS) return false;
    if (!accepts(code) || !timingSafeEqual(digest(code), entry.expected)) {
      entry.failures.push({ address, time: now });
      return false;
    }

    const token = randomBytes(32).toString('base64url');
    const sessions = entry.sessions;
    sessions.delete(sessionKey(req, entry.name));
    for (const [key, expires] of sessions) if (expires <= now) sessions.delete(key);
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    sessions.set(digest(token).toString('hex'), now + SESSION_SECONDS * 1000);
    writeCookie(res, entry, token);
    return true;
  }

  function logout(req, res, seat) {
    const entry = lookup(seat);
    if (!entry) return;
    entry.sessions.delete(sessionKey(req, entry.name));
    writeCookie(res, entry, '');
  }

  return { authorized, login, logout };
}
