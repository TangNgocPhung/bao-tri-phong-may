const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const backend = fs.readFileSync(path.join(root, 'apps-script/Code.gs'), 'utf8');
const html = fs.readFileSync(path.join(root, 'Cham_trac_nghiem.html'), 'utf8');
const jpeg = tag => Buffer.from([255, 216, 255, 224, tag]);

const iterator = values => {
  let i = 0;
  return { hasNext: () => i < values.length, next: () => values[i++] };
};

// The teacher's own workspace folder still lives on Drive (ws.json and scan images): a tiny in-memory stand-in.
class File {
  constructor(name, content) { this.name = name; this.content = content; }
  getBlob() { return { getBytes: () => this.content }; }
}
class Folder {
  constructor(name) { this.name = name; this.files = []; }
  createFile(name, content) { const file = new File(name, content); this.files.push(file); return file; }
  getFilesByName(name) { return iterator(this.files.filter(f => f.name === name)); }
}

const SERVICE_KEY = 'sb_secret_test';

// An in-memory Supabase: only the REST and Storage calls that Code.gs makes.
function fakeSupabase() {
  const rows = new Map(), objects = new Map(), requests = [];
  const state = { failWith: 0, key: SERVICE_KEY };
  const reply = (code, body) => ({
    getResponseCode: () => code,
    getContentText: () => Buffer.isBuffer(body) ? body.toString() : typeof body === 'string' ? body : JSON.stringify(body),
    getContent: () => body
  });
  const idFilter = u => { const v = u.searchParams.get('id'); return v && v.startsWith('eq.') ? v.slice(3) : null; };
  const fetch = (url, options) => {
    const u = new URL(url), method = options.method.toUpperCase(), p = decodeURIComponent(u.pathname);
    requests.push({ method, path: p, headers: options.headers });
    assert.equal(u.origin, 'https://test.supabase.co');
    assert.equal(options.headers.apikey, state.key);
    if (state.failWith) return reply(state.failWith, { message: 'boom' });
    const json = options.contentType === 'application/json' ? JSON.parse(options.payload) : null;
    if (p === '/rest/v1/dot_cham') {
      const id = idFilter(u);
      if (method === 'GET') {
        const columns = u.searchParams.get('select').split(',');
        return reply(200, [...rows.values()].filter(r => !id || r.id === id)
          .map(r => Object.fromEntries(columns.map(c => [c, r[c]]))));
      }
      if (method === 'POST') {
        assert.equal(u.searchParams.get('on_conflict'), 'id');
        assert.match(options.headers.Prefer, /merge-duplicates/);
        json.forEach(r => rows.set(r.id, { ...rows.get(r.id), ...r }));
        return reply(201, '');
      }
      if (method === 'DELETE') { assert.ok(id, 'refusing to delete every row'); rows.delete(id); return reply(204, ''); }
    }
    if (p === '/storage/v1/object/list/dot-cham' && method === 'POST') {
      return reply(200, [...objects.keys()].filter(k => k.startsWith(json.prefix + '/'))
        .map(k => ({ name: k.slice(json.prefix.length + 1) })));
    }
    if (p === '/storage/v1/object/sign/dot-cham' && method === 'POST') {
      assert.ok(json.expiresIn > 0 && json.expiresIn <= 3600);
      return reply(200, json.paths.map(k => objects.has(k)
        ? { path: k, signedURL: '/object/sign/dot-cham/' + k + '?token=t', error: null }
        : { path: k, signedURL: null, error: 'Either the object does not exist or you do not have access to it' }));
    }
    if (p === '/storage/v1/object/copy' && method === 'POST') {
      if (!objects.has(json.sourceKey)) return reply(404, { error: 'not_found' });
      if (objects.has(json.destinationKey)) return reply(409, { error: 'Duplicate' });
      objects.set(json.destinationKey, objects.get(json.sourceKey));
      return reply(200, { Key: json.destinationKey });
    }
    if (p === '/storage/v1/object/dot-cham' && method === 'DELETE') {
      json.prefixes.forEach(k => objects.delete(k));
      return reply(200, []);
    }
    if (p.startsWith('/storage/v1/object/dot-cham/')) {
      const key = p.slice('/storage/v1/object/dot-cham/'.length);
      if (method === 'POST') {
        assert.equal(options.contentType, 'image/jpeg');
        if (objects.has(key) && options.headers['x-upsert'] !== 'true') return reply(409, { error: 'Duplicate' });
        objects.set(key, Buffer.from(options.payload));
        return reply(200, { Key: key });
      }
      if (method === 'GET') return objects.has(key) ? reply(200, objects.get(key)) : reply(400, { error: 'not_found' });
    }
    return reply(404, { error: 'unexpected ' + method + ' ' + p });
  };
  return { fetch, rows, objects, requests, state };
}

function server() {
  const teachers = {}, logs = [];
  const supabase = fakeSupabase();
  const props = { SUPABASE_URL: 'https://test.supabase.co/', SUPABASE_SERVICE_KEY: SERVICE_KEY };
  const context = vm.createContext({ console,
    ContentService: { MimeType: {}, createTextOutput: text => ({ setMimeType: () => text }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => props[key] }) },
    UrlFetchApp: { fetch: supabase.fetch },
    Logger: { log: text => logs.push(text) },
    Utilities: {
      base64Decode: text => Buffer.from(text, 'base64'),
      base64Encode: bytes => Buffer.from(bytes).toString('base64'),
      newBlob: (bytes, type, name) => ({ bytes, name })
    } });
  vm.runInContext(backend, context);
  context.nguoiDung_ = token => token ? { taiKhoan: token, hoTen: 'GV ' + token, admin: token === 'admin' } : null;
  context.thuMucCham_ = user => teachers[user.taiKhoan] ||= new Folder(user.taiKhoan);
  const call = (payload, token = 'gv') =>
    JSON.parse(context.doPost({ postData: { contents: JSON.stringify({ token, ...payload }) } }));
  const images = sid => [...supabase.objects.keys()].filter(k => k.startsWith(sid + '/')).map(k => k.slice(sid.length + 1)).sort();
  return { context, call, teachers, props, logs, supabase, images };
}

const paper = (id, extra = {}) => ({ id, reviewed: true, ...extra });
const record = (id, papers, time = 1000, extra = {}) =>
  JSON.stringify({ id, title: 'Đợt ' + id, time, reviewed: papers.length, bytes: 10, papers, ...extra });
const upload = (srv, sid, key, tag = 1) =>
  srv.call({ action: 'ws_dot_image', sid, key, data: jpeg(tag).toString('base64') });

test('a session is listed only after every image is stored', () => {
  const srv = server();
  const request = { action: 'ws_dot_save', record: record('s1', [paper('a'), paper('b')]) };
  assert.deepEqual(srv.call(request), { ok: true, done: false, missing: ['a', 'b'], remaining: 0 });
  assert.equal(srv.call({ action: 'ws_dot_list' }).sessions.length, 0);
  upload(srv, 's1', 'a');
  assert.deepEqual(srv.call(request).missing, ['b']);
  upload(srv, 's1', 'b');
  assert.equal(srv.call(request).done, true);
  const [listed] = srv.call({ action: 'ws_dot_list' }).sessions;
  assert.equal(listed.id, 's1');
  assert.equal(listed.count, 2);
  assert.equal(JSON.parse(srv.call({ action: 'ws_dot_load', sid: 's1' }).record).user, 'gv');
  assert.equal(srv.call({ action: 'ws_dot_image_get', sid: 's1', key: 'a' }).data, jpeg(1).toString('base64'));
});

test('images already synced with the open workspace are copied in small batches', () => {
  const srv = server();
  const ids = Array.from({ length: 45 }, (_, i) => 'p' + i);
  const workspace = srv.context.thuMucCham_({ taiKhoan: 'gv' });
  ids.forEach(id => workspace.createFile(id + '.jpg', jpeg(2)));
  const request = { action: 'ws_dot_save', record: record('s1', ids.map(id => paper(id))), ws: ids };
  assert.equal(srv.call(request).remaining, 25);
  assert.equal(srv.call(request).remaining, 5);
  assert.equal(srv.call(request).done, true);
  assert.equal(srv.images('s1').length, 45);
  assert.equal(srv.supabase.rows.get('s1').paper_count, 45);
});

test('a workspace image is not used unless the browser says it is current', () => {
  const srv = server();
  srv.context.thuMucCham_({ taiKhoan: 'gv' }).createFile('a.jpg', jpeg(2));
  const result = srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')]) });
  assert.deepEqual(result.missing, ['a']);
});

test('merged sessions copy images from their sources; removed and rotated images are trashed', () => {
  const srv = server();
  for (const [sid, id] of [['s1', 'a'], ['s2', 'b']]) {
    upload(srv, sid, id);
    srv.call({ action: 'ws_dot_save', record: record(sid, [paper(id)]) });
  }
  assert.equal(srv.call({ action: 'ws_dot_save', record: record('s2', [paper('a'), paper('b')], 2000),
    from: ['s1', 's2'] }).done, true);
  assert.deepEqual(srv.images('s2'), ['a.jpg', 'b.jpg']);

  const rotated = { action: 'ws_dot_save', record: record('s2', [paper('b', { imageRev: 'r1' })], 3000) };
  assert.deepEqual(srv.call(rotated).missing, ['b_r1']);
  upload(srv, 's2', 'b_r1', 9);
  assert.equal(srv.call(rotated).done, true);
  assert.deepEqual(srv.images('s2'), ['b_r1.jpg']);
});

test('an older copy never overwrites a newer one', () => {
  const srv = server();
  upload(srv, 's1', 'a');
  srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')], 2000) });
  assert.equal(srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')], 1000) }).stale, true);
  assert.equal(srv.call({ action: 'ws_dot_list' }).sessions[0].time, 2000);
});

test('every teacher sees, opens and keeps saving a colleague session; the owner stays the first saver', () => {
  const srv = server();
  upload(srv, 's1', 'a');
  srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')], 1000) });
  const seen = srv.call({ action: 'ws_dot_list' }, 'other').sessions;
  assert.equal(seen.length, 1);
  assert.equal(seen[0].owner, 'GV gv');
  assert.equal(seen[0].canEdit, false);
  assert.equal(srv.call({ action: 'ws_dot_list' }).sessions[0].canEdit, true);
  assert.equal(srv.call({ action: 'ws_dot_list' }, 'admin').sessions[0].canEdit, true);
  assert.equal(srv.call({ action: 'ws_dot_load', sid: 's1' }, 'other').ok, true);
  assert.equal(srv.call({ action: 'ws_dot_image_get', sid: 's1', key: 'a' }, 'other').ok, true);

  // The colleague saves a newer copy: the owner does not change, the last editor does.
  assert.equal(srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')], 2000, { user: 'other' }) }, 'other').done, true);
  const [after] = srv.call({ action: 'ws_dot_list' }).sessions;
  assert.equal(after.user, 'gv');
  assert.equal(after.owner, 'GV gv');
  assert.equal(after.editor, 'GV other');
  assert.equal(JSON.parse(srv.call({ action: 'ws_dot_load', sid: 's1' }).record).user, 'gv');
});

test('only the owner or an admin can rename or delete a shared session', () => {
  const srv = server();
  upload(srv, 's1', 'a');
  srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')], 1000) });
  const rename = (token, title) => srv.call({ action: 'ws_dot_rename', sid: 's1', title, time: 5000 }, token);
  assert.match(rename('other', 'Của người khác').error, /GV gv/);
  assert.match(srv.call({ action: 'ws_dot_delete', sid: 's1' }, 'other').error, /GV gv/);
  assert.equal(srv.call({ action: 'ws_dot_list' }).sessions[0].title, 'Đợt s1');
  assert.equal(rename('admin', 'Quản trị đổi').ok, true);
  assert.equal(srv.call({ action: 'ws_dot_delete', sid: 's1' }, 'other').ok, false);
  assert.equal(srv.call({ action: 'ws_dot_delete', sid: 's1' }).ok, true);
  assert.equal(srv.call({ action: 'ws_dot_list' }, 'other').sessions.length, 0);
});

test('rename, delete, and re-upload after delete', () => {
  const srv = server();
  upload(srv, 's1', 'a');
  srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')]) });
  assert.equal(srv.call({ action: 'ws_dot_rename', sid: 's1', title: 'Tên mới', time: 5000 }).time, 5000);
  assert.equal(srv.call({ action: 'ws_dot_list' }).sessions[0].title, 'Tên mới');

  assert.equal(srv.call({ action: 'ws_dot_delete', sid: 's1' }).ok, true);
  assert.equal(srv.call({ action: 'ws_dot_list' }).sessions.length, 0);
  assert.equal(srv.call({ action: 'ws_dot_load', sid: 's1' }).ok, false);
  assert.deepEqual(srv.images('s1'), []);
  // A deleted session starts from scratch: its images are gone too.
  const request = { action: 'ws_dot_save', record: record('s1', [paper('a')], 6000) };
  assert.deepEqual(srv.call(request).missing, ['a']);
});

test('invalid input and expired logins are rejected', () => {
  const srv = server();
  for (const bad of [record('../x', [paper('a')]), record('s1', []), record('s1', [paper('a/b')]),
    record('s1', [paper('a')], 0)]) {
    assert.equal(srv.call({ action: 'ws_dot_save', record: bad }).ok, false);
  }
  assert.equal(srv.call({ action: 'ws_dot_image', sid: 's1', key: 'a', data: 'AAAA' }).ok, false);
  assert.equal(srv.call({ action: 'ws_dot_list' }, '').expired, true);
});

test('every button on the grading page is still wired to the script', () => {
  const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
  const markup = html.replace(/<script\b[\s\S]*?<\/script>/g, '');
  const unwired = [...markup.matchAll(/<button\b[^>]*\sid="([^"]+)"[^>]*>/g)]
    .filter(([tag, id]) => !/type="submit"/.test(tag) &&
      !script.includes("$('" + id + "')") && !script.includes("getElementById('" + id + "')"))
    .map(m => m[1]);
  assert.deepEqual(unwired, []);
  for (const name of ['new-session', 'sessions-open']) {
    assert.ok(script.includes("document.querySelectorAll('." + name + "').forEach"), name);
  }
});

// ----- Browser side, talking to the real Apps Script code above -----

// Stands in for the browser's fetch of a signed Supabase link.
const signedFetch = (srv, log = []) => async url => {
  log.push(url);
  const u = new URL(url), prefix = '/storage/v1/object/sign/dot-cham/', p = decodeURIComponent(u.pathname);
  assert.equal(u.origin, 'https://test.supabase.co');
  const body = p.startsWith(prefix) && u.searchParams.get('token') === 't' ? srv.supabase.objects.get(p.slice(prefix.length)) : null;
  return { ok: !!body, status: body ? 200 : 400, arrayBuffer: async () => body ? Uint8Array.from(body).buffer : new ArrayBuffer(0) };
};

function page(srv, { account = 'gv', transport, fetch } = {}) {
  const stores = { files: new Map(), sessions: new Map() };
  const calls = [], toasts = [];
  const context = vm.createContext({ console, Blob, atob, Uint8Array, Map, Set, Promise, Date, JSON, ...(fetch ? { fetch } : {}),
    FileReader: class {
      readAsDataURL(blob) {
        blob.arrayBuffer().then(buffer => {
          this.result = 'data:image/jpeg;base64,' + Buffer.from(buffer).toString('base64');
          this.onload();
        });
      }
    },
    window: { gradingAccount: account },
    state: { sessionId: null, papers: [] },
    WS: { saved: new WeakSet() },
    flushWorkspace: async () => {},
    progress() {}, endProgress() {}, wsBadge() {},
    toast: message => toasts.push(message),
    $: () => ({ open: false }),
    savedKey: kind => account + '|' + kind,
    sameUser: user => String(user || '').toLowerCase() === account.toLowerCase(),
    // Mirrors the IndexedDB helper: the callback receives an object store.
    savedOp: async (mode, run, store = 'files') => {
      const map = stores[store];
      return run({ get: k => map.get(k), put: (v, k) => { map.set(k, v); }, delete: k => { map.delete(k); },
        getAll: () => [...map.values()] });
    },
    wsCall: async payload => {
      calls.push(payload.action);
      const result = transport ? await transport(payload) : srv.call(payload, account);
      if (!result.ok) throw Error(result.error);
      return result;
    } });
  const between = (start, end) => {
    const a = html.indexOf(start), b = html.indexOf(end, a);
    assert.ok(a >= 0 && b > a, 'missing code: ' + start);
    return html.slice(a, b);
  };
  vm.runInContext([
    between('// Đợt chấm đã lưu trên đám mây', 'function scheduleSessionSave(){'),
    between('async function listSessions(){', 'async function renderSessions(){'),
    between('// Xóa trên đám mây trước', 'async function deleteSession(id){'),
    'globalThis.api={CLOUD,pushSession,pullSession,ensureLocal,knownSessions,refreshCloudList,removeSession,changedElsewhere};'
  ].join('\n'), context);
  return { ...context.api, context, stores, calls, toasts };
}

const localSession = (id, tags, time = 1000, user = 'gv') => ({ id, user, title: 'Đợt ' + id, time,
  reviewed: tags.length, bytes: 10,
  papers: tags.map(tag => ({ id: 'p' + tag, reviewed: true, blob: new Blob([jpeg(tag)]) })) });
// Array.from: the page's arrays come from another VM realm.
const statuses = async client => Array.from(await client.knownSessions(), r => r.status);

test('a session saved on one computer opens with the same images on another', async () => {
  const srv = server();
  const first = page(srv), second = page(srv);
  first.stores.sessions.set('s1', localSession('s1', [1, 2, 3]));
  await first.refreshCloudList();
  assert.deepEqual(await statuses(first), ['localOnly']);
  assert.equal(await first.pushSession('s1'), true);
  await first.refreshCloudList();
  assert.deepEqual(await statuses(first), ['synced']);

  await second.refreshCloudList();
  assert.deepEqual(await statuses(second), ['remoteOnly']);
  const pulled = await second.ensureLocal('s1');
  assert.equal(pulled.papers.length, 3);
  assert.deepEqual(Buffer.from(await pulled.papers[2].blob.arrayBuffer()), jpeg(3));
  assert.deepEqual(await statuses(second), ['synced']);
});

test('the answer-sheet template travels with the session, so another computer draws the bubbles in the same places', async () => {
  const srv = server();
  const first = page(srv), second = page(srv);
  const template = { version: 1, name: 'Phiếu TNTL 2025', width: 1000, height: 1414, radius: 9, grids: [{ id: 'g1', x1: 100, y1: 200, x2: 300, y2: 400 }] };
  first.stores.sessions.set('s1', { ...localSession('s1', [1, 2]), template });
  await first.pushSession('s1');
  await second.refreshCloudList();
  const pulled = await second.ensureLocal('s1');
  assert.deepEqual(JSON.parse(JSON.stringify(pulled.template)), template);
});

test('opening a session switches to the template it was graded with', async () => {
  const a = html.indexOf('function useSessionTemplate('), b = html.indexOf('async function openSession(', a);
  assert.ok(a >= 0 && b > a, 'missing useSessionTemplate');
  const phone = { version: 1, name: 'Mẫu cũ trên điện thoại', width: 1000, height: 1414, radius: 9, grids: [{ id: 'g1', x1: 90, y1: 230, x2: 290, y2: 430 }] };
  const graded = { ...phone, name: 'Phiếu TNTL 2025', grids: [{ id: 'g1', x1: 100, y1: 200, x2: 300, y2: 400 }] };
  const context = vm.createContext({ JSON, state: { template: phone, background: 'old' },
    validateTemplate: t => { if (!t || t.version !== 1) throw Error('bad'); return t; }, upgradeTemplate: t => t, drawBlank: t => 'blank:' + t.name });
  vm.runInContext(html.slice(a, b) + 'globalThis.useSessionTemplate=useSessionTemplate;', context);
  assert.equal(context.useSessionTemplate(undefined), false, 'old sessions without a template keep the current one');
  assert.equal(context.useSessionTemplate({ version: 99 }), false, 'an invalid template is ignored');
  assert.equal(context.state.template, phone);
  assert.equal(context.useSessionTemplate(graded), true);
  assert.deepEqual(JSON.parse(JSON.stringify(context.state.template)), graded);
  assert.equal(context.state.background, 'blank:Phiếu TNTL 2025');
  assert.equal(context.useSessionTemplate(graded), false, 'same template: nothing changes');
  assert.ok(html.includes("keyFile:$('key-filename').textContent,template:state.template,"), 'saveSession stores the template');
});

test('saving again uploads no images; only newer copies are downloaded', async () => {
  const srv = server();
  const first = page(srv), second = page(srv);
  first.stores.sessions.set('s1', localSession('s1', [1, 2]));
  await first.pushSession('s1');
  await second.refreshCloudList();
  await second.ensureLocal('s1');

  first.calls.length = 0;
  first.stores.sessions.set('s1', { ...localSession('s1', [1, 2], 2000), title: 'Đã sửa' });
  await first.refreshCloudList();
  assert.deepEqual(await statuses(first), ['localNewer']);
  await first.pushSession('s1');
  assert.ok(!first.calls.includes('ws_dot_image'));

  second.calls.length = 0;
  await second.refreshCloudList();
  assert.deepEqual(await statuses(second), ['remoteNewer']);
  assert.equal((await second.ensureLocal('s1')).title, 'Đã sửa');
  assert.ok(!second.calls.includes('ws_dot_image_get'), 'unchanged images are reused');
});

test('opening a session downloads images straight from signed links, without one Apps Script call per image', async () => {
  const srv = server();
  const first = page(srv), links = [];
  first.stores.sessions.set('s1', localSession('s1', [1, 2, 3]));
  await first.pushSession('s1');
  const loaded = srv.call({ action: 'ws_dot_load', sid: 's1' });
  assert.deepEqual(Object.keys(loaded.urls).sort(), ['p1', 'p2', 'p3']);
  assert.ok(!JSON.stringify(loaded).includes(SERVICE_KEY));

  const second = page(srv, { fetch: signedFetch(srv, links) });
  await second.refreshCloudList();
  const pulled = await second.ensureLocal('s1');
  assert.equal(links.length, 3);
  assert.ok(!second.calls.includes('ws_dot_image_get'));
  assert.deepEqual(Buffer.from(await pulled.papers[1].blob.arrayBuffer()), jpeg(2));
  assert.equal(pulled.papers[1].blob.type, 'image/jpeg');
});

test('if a signed link fails, the remaining images come through Apps Script', async () => {
  const srv = server();
  const first = page(srv);
  first.stores.sessions.set('s1', localSession('s1', [1, 2, 3]));
  await first.pushSession('s1');
  let tries = 0;
  const broken = async () => { tries++; return { ok: false, status: 403, arrayBuffer: async () => new ArrayBuffer(0) }; };
  const second = page(srv, { fetch: broken });
  await second.refreshCloudList();
  const pulled = await second.ensureLocal('s1');
  assert.ok(tries >= 1 && tries <= 3);
  assert.equal(second.calls.filter(c => c === 'ws_dot_image_get').length, 3);
  assert.deepEqual(Buffer.from(await pulled.papers[2].blob.arrayBuffer()), jpeg(3));
});

test('a session still loads when Supabase cannot sign links', () => {
  const srv = server();
  upload(srv, 's1', 'a');
  srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')]) });
  const fetch = srv.context.UrlFetchApp.fetch;
  srv.context.UrlFetchApp.fetch = (url, o) => /\/object\/sign\//.test(url) ? { getResponseCode: () => 500, getContentText: () => 'down' } : fetch(url, o);
  const loaded = srv.call({ action: 'ws_dot_load', sid: 's1' });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.urls, undefined);
});

test('a stale computer cannot overwrite the shared copy', async () => {
  const srv = server();
  const first = page(srv), stale = page(srv);
  first.stores.sessions.set('s1', localSession('s1', [1], 2000));
  await first.pushSession('s1');
  stale.stores.sessions.set('s1', localSession('s1', [1], 1000));
  await assert.rejects(stale.pushSession('s1'), /bản mới hơn/);
});

test('deleting removes both copies, and another computer is told it was deleted', async () => {
  const srv = server();
  const first = page(srv), second = page(srv);
  first.stores.sessions.set('s1', localSession('s1', [1]));
  await first.pushSession('s1');
  await second.refreshCloudList();
  await second.ensureLocal('s1');
  await first.removeSession('s1');
  assert.equal(first.stores.sessions.size, 0);
  await second.refreshCloudList();
  assert.deepEqual(await statuses(second), ['removed']);
});

test('with an old server, local sessions stay usable and synced ones are not half-deleted', async () => {
  const old = async () => ({ ok: false, error: 'Yêu cầu không hợp lệ.' });
  const srv = server();
  const client = page(srv, { transport: old });
  client.stores.sessions.set('s1', localSession('s1', [1]));
  await client.refreshCloudList();
  assert.match(client.CLOUD.error, /Apps Script/);
  assert.deepEqual(await statuses(client), ['']);
  await assert.rejects(client.pushSession('s1'), /Apps Script/);
  await client.removeSession('s1');
  assert.equal(client.stores.sessions.size, 0);

  client.stores.sessions.set('s2', localSession('s2', [1]));
  client.stores.files.set('gv|cloud|s2', { time: 1000 });
  await assert.rejects(client.removeSession('s2'), /giữ nguyên/);
  assert.equal(client.stores.sessions.size, 1);
});

test('a colleague on another account sees, opens and keeps saving a shared session but cannot delete it', async () => {
  const srv = server();
  const owner = page(srv, { account: 'gv' }), colleague = page(srv, { account: 'other' });
  owner.stores.sessions.set('s1', localSession('s1', [1, 2]));
  await owner.pushSession('s1');

  await colleague.refreshCloudList();
  const [row] = await colleague.knownSessions();
  assert.equal(row.status, 'remoteOnly');
  assert.equal(row.remote.owner, 'GV gv');
  assert.equal(row.remote.canEdit, false);
  const pulled = await colleague.ensureLocal('s1');
  assert.equal(pulled.papers.length, 2);

  await assert.rejects(colleague.removeSession('s1'), /giữ nguyên/);
  assert.equal(colleague.stores.sessions.size, 1);

  colleague.stores.sessions.set('s1', { ...pulled, title: 'Chấm tiếp', time: 3000 });
  assert.equal(await colleague.pushSession('s1'), true);
  await owner.refreshCloudList();
  assert.deepEqual(await statuses(owner), ['remoteNewer']);
  assert.equal((await owner.ensureLocal('s1')).title, 'Chấm tiếp');
  assert.equal((await owner.knownSessions())[0].remote.owner, 'GV gv');
});

test('without Supabase settings every session call explains what to configure', () => {
  const srv = server();
  delete srv.props.SUPABASE_SERVICE_KEY;
  for (const action of ['ws_dot_list', 'ws_dot_load', 'ws_dot_delete']) {
    const result = srv.call({ action, sid: 's1' });
    assert.equal(result.ok, false);
    assert.match(result.error, /SUPABASE_SERVICE_KEY/);
  }
  srv.props.SUPABASE_SERVICE_KEY = SERVICE_KEY;
  srv.props.SUPABASE_URL = 'http://not-https.example';
  assert.match(srv.call({ action: 'ws_dot_list' }).error, /SUPABASE_URL/);
  assert.equal(srv.supabase.requests.length, 0);
});

test('a Supabase outage is reported, never as a saved session', () => {
  const srv = server();
  upload(srv, 's1', 'a');
  srv.supabase.state.failWith = 500;
  const result = srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')]) });
  assert.equal(result.ok, false);
  assert.match(result.error, /Supabase trả lỗi 500/);
  srv.supabase.state.failWith = 0;
  assert.equal(srv.call({ action: 'ws_dot_list' }).sessions.length, 0);
});

test('the secret key is sent only to Supabase, as apikey (and as Bearer only for legacy JWT keys)', () => {
  const srv = server();
  const result = srv.call({ action: 'ws_dot_list' });
  assert.ok(!JSON.stringify(result).includes(SERVICE_KEY));
  assert.ok(srv.supabase.requests.every(r => r.headers.Authorization === undefined));
  srv.props.SUPABASE_SERVICE_KEY = srv.supabase.state.key = 'eyJlegacy';
  assert.equal(srv.call({ action: 'ws_dot_list' }).ok, true);
  assert.equal(srv.supabase.requests.at(-1).headers.Authorization, 'Bearer eyJlegacy');
});

test('kiemTraSupabase checks both the table and the image bucket', () => {
  const srv = server();
  srv.context.kiemTraSupabase();
  assert.equal(srv.logs.length, 2);
  assert.match(srv.logs[0], /dot_cham: OK/);
  assert.match(srv.logs[1], /dot-cham: OK/);
});

test('a deleted session removes its row and every image; other sessions are untouched', () => {
  const srv = server();
  for (const sid of ['s1', 's2']) {
    upload(srv, sid, 'a');
    srv.call({ action: 'ws_dot_save', record: record(sid, [paper('a')]) });
  }
  assert.equal(srv.call({ action: 'ws_dot_delete', sid: 's1' }).ok, true);
  assert.deepEqual(srv.images('s1'), []);
  assert.deepEqual(srv.images('s2'), ['a.jpg']);
  assert.deepEqual([...srv.supabase.rows.keys()], ['s2']);
});
