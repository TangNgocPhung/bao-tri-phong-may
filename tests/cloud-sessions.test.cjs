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

// A tiny in-memory Drive. Like DriveApp, name searches also return trashed items.
class File {
  constructor(name, content) { this.name = name; this.content = content; this.trashed = false; }
  getName() { return this.name; }
  isTrashed() { return this.trashed; }
  setTrashed(value) { this.trashed = value; }
  setContent(text) { this.content = text; }
  getBlob() {
    return { getDataAsString: () => String(this.content), getBytes: () => this.content };
  }
  makeCopy(name, folder) { return folder.add(new File(name, this.content)); }
}
class Folder {
  constructor(name) { this.name = name; this.files = []; this.folders = []; this.trashed = false; }
  getName() { return this.name; }
  isTrashed() { return this.trashed; }
  setTrashed(value) { this.trashed = value; }
  add(file) { this.files.push(file); return file; }
  createFile(name, content) {
    return this.add(typeof name === 'string' ? new File(name, content) : new File(name.name, name.bytes));
  }
  createFolder(name) { const folder = new Folder(name); this.folders.push(folder); return folder; }
  getFiles() { return iterator(this.files.slice()); }
  getFolders() { return iterator(this.folders.slice()); }
  getFilesByName(name) { return iterator(this.files.filter(f => f.name === name)); }
  getFoldersByName(name) { return iterator(this.folders.filter(f => f.name === name)); }
  live(name) { return this.folders.find(f => f.name === name && !f.trashed); }
  liveFiles() { return this.files.filter(f => !f.trashed).map(f => f.name).sort(); }
}

function server() {
  const teachers = {};
  const root = new Folder('goc');
  const context = vm.createContext({ console,
    ContentService: { MimeType: {}, createTextOutput: text => ({ setMimeType: () => text }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      base64Decode: text => Buffer.from(text, 'base64'),
      base64Encode: bytes => Buffer.from(bytes).toString('base64'),
      newBlob: (bytes, type, name) => ({ bytes, name })
    } });
  vm.runInContext(backend, context);
  context.nguoiDung_ = token => token ? { taiKhoan: token, hoTen: 'GV ' + token, admin: token === 'admin' } : null;
  context.thuMucGocCham_ = () => root;
  context.thuMucCham_ = user => teachers[user.taiKhoan] ||= new Folder(user.taiKhoan);
  const call = (payload, token = 'gv') =>
    JSON.parse(context.doPost({ postData: { contents: JSON.stringify({ token, ...payload }) } }));
  const sessionFolder = id => root.live('dot-cham-chung')?.live(id);
  return { context, call, teachers, root, sessionFolder };
}

const paper = (id, extra = {}) => ({ id, reviewed: true, ...extra });
const record = (id, papers, time = 1000, extra = {}) =>
  JSON.stringify({ id, title: 'Đợt ' + id, time, reviewed: papers.length, bytes: 10, papers, ...extra });
const upload = (srv, sid, key, tag = 1) =>
  srv.call({ action: 'ws_dot_image', sid, key, data: jpeg(tag).toString('base64') });

test('a session is listed only after every image is on Drive', () => {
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
  assert.equal(srv.sessionFolder('s1').liveFiles().filter(n => n.endsWith('.jpg')).length, 45);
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
  assert.deepEqual(srv.sessionFolder('s2').liveFiles(), ['a.jpg', 'b.jpg', 'dot.json']);

  const rotated = { action: 'ws_dot_save', record: record('s2', [paper('b', { imageRev: 'r1' })], 3000) };
  assert.deepEqual(srv.call(rotated).missing, ['b_r1']);
  upload(srv, 's2', 'b_r1', 9);
  assert.equal(srv.call(rotated).done, true);
  assert.deepEqual(srv.sessionFolder('s2').liveFiles(), ['b_r1.jpg', 'dot.json']);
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

test('rename, delete, re-upload after delete, and a rebuilt index', () => {
  const srv = server();
  upload(srv, 's1', 'a');
  srv.call({ action: 'ws_dot_save', record: record('s1', [paper('a')]) });
  assert.equal(srv.call({ action: 'ws_dot_rename', sid: 's1', title: 'Tên mới', time: 5000 }).time, 5000);
  const dir = srv.root.live('dot-cham-chung');
  dir.files.find(f => f.name === 'ds-dot.json').setContent('{broken');
  assert.equal(srv.call({ action: 'ws_dot_list' }).sessions[0].title, 'Tên mới');

  assert.equal(srv.call({ action: 'ws_dot_delete', sid: 's1' }).ok, true);
  assert.equal(srv.call({ action: 'ws_dot_list' }).sessions.length, 0);
  assert.equal(srv.call({ action: 'ws_dot_load', sid: 's1' }).ok, false);
  // The trashed folder must not be reused.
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

function page(srv, { account = 'gv', transport } = {}) {
  const stores = { files: new Map(), sessions: new Map() };
  const calls = [], toasts = [];
  const context = vm.createContext({ console, Blob, atob, Uint8Array, Map, Set, Promise, Date, JSON,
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
    between('// Đợt chấm đã lưu trên Drive', 'function scheduleSessionSave(){'),
    between('async function listSessions(){', 'async function renderSessions(){'),
    between('// Xóa trên Drive trước', 'async function deleteSession(id){'),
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

test('a stale computer cannot overwrite Drive', async () => {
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
