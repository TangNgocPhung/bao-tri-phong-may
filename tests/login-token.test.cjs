const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'Cham_trac_nghiem.html'), 'utf8');

function makeServer() {
  const props = new Map();
  const webSafe = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  const context = vm.createContext({
    Date, JSON, Number, String, Math, Array, Object, Error, Buffer,
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props.get(k) ?? null, setProperty: (k, v) => props.set(k, String(v)) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {} }) },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      getUuid: () => crypto.randomUUID(),
      base64EncodeWebSafe: s => webSafe(typeof s === 'string' ? Buffer.from(s, 'utf8') : s),
      base64DecodeWebSafe: s => [...Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')],
      computeHmacSha256Signature: (text, key) => [...crypto.createHmac('sha256', key).update(text).digest()],
      newBlob: bytes => ({ getDataAsString: () => Buffer.from(bytes).toString('utf8') }),
    },
  });
  vm.runInContext(code, context);
  return { context, props };
}

test('a signed login token survives for days and identifies the teacher', () => {
  const { context } = makeServer();
  const token = context.taoToken_({ taiKhoan: 'gv1', hoTen: 'Nguyễn Thị Kim Phụng', admin: false });
  const user = context.nguoiDung_(token);
  assert.equal(user.taiKhoan, 'gv1');
  assert.equal(user.hoTen, 'Nguyễn Thị Kim Phụng');
  assert.deepEqual({ ...context.kiemTraPhien_({ token }) }, { ok: true, hoTen: 'Nguyễn Thị Kim Phụng' });
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 89 * 86400000;
    assert.ok(context.nguoiDung_(token), 'still valid after 89 days');
    Date.now = () => realNow() + 91 * 86400000;
    assert.equal(context.nguoiDung_(token), null, 'expired after 90 days');
    assert.equal(context.kiemTraPhien_({ token }).expired, true);
  } finally { Date.now = realNow; }
});

test('forged, edited and foreign tokens are rejected', () => {
  const { context } = makeServer();
  const other = makeServer().context;
  const token = context.taoToken_({ taiKhoan: 'gv1', admin: false });
  const [, body, sig] = token.split('.');
  const edited = Buffer.from(JSON.stringify({ u: { taiKhoan: 'gv1', admin: true }, e: Date.now() + 1e9, v: '1' })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  assert.equal(context.nguoiDung_('s.' + edited + '.' + sig), null, 'payload edited to admin');
  assert.equal(context.nguoiDung_('s.' + body + '.AAAA'), null, 'bad signature');
  assert.equal(other.nguoiDung_(token), null, 'token signed by another secret');
  assert.equal(context.nguoiDung_('garbage'), null);
  assert.equal(context.nguoiDung_(''), null);
});

test('dangXuatTatCa invalidates every issued token', () => {
  const { context } = makeServer();
  const token = context.taoToken_({ taiKhoan: 'gv1', admin: false });
  assert.ok(context.nguoiDung_(token));
  context.dangXuatTatCa();
  assert.equal(context.nguoiDung_(token), null);
});

test('page: keeps the token only when asked, checks it with the server, and clears it on logout', () => {
  assert.match(html, /id="grading-remember" type="checkbox" checked/);
  assert.match(html, /send\(\{action: 'me', token: savedLogin\.token\}\)/);
  assert.match(html, /localStorage\.setItem\(LOGIN_KEY, JSON\.stringify\(\{account, token: result\.token/);
  assert.match(html, /forgetLogin\(\);\n\s+window\.gradingSigningOut = true;/);
  assert.ok(!/matKhau[^\n]*localStorage|localStorage[^\n]*password\.value/.test(html), 'password must never be stored');
});
