const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const backend = fs.readFileSync(path.join(root, 'apps-script/Code.gs'), 'utf8');
const html = fs.readFileSync(path.join(root, 'Cham_trac_nghiem.html'), 'utf8');
const oldAt = '2026-11-05T09:00:00.000Z';
const newAt = '2026-11-06T09:30:00.000Z';
const exam = 'Kiểm tra giữa học kỳ I';
const lookup = { ten: 'Trần Hào Nghi', lop: '10CD1' };
const record = (score = 8) => ({ name: 'TRẦN HÀO NGHI', className: '10CD1',
  electiveClass: 'TC_MOS_13', sbd: '10130038', code: '2001', score,
  correct: score === 8 ? 32 : 38, total: 40, img: '',
  detail: [['10', score === 8 ? 'A' : 'D', 'D', score === 8 ? 0 : 1]] });
const snapshot = (at, score = 8) => ({ at, teacher: 'Tăng Ngọc Phụng', records: [record(score)] });
const iterator = values => {
  let i = 0;
  return { hasNext: () => i < values.length, next: () => values[i++] };
};
function file(name, exams, updated = newAt) {
  return { name, text: JSON.stringify({ exams }), updated: new Date(updated), ignoreWrites: false,
    getName() { return this.name; },
    getLastUpdated() { return this.updated; },
    getBlob() { return { getDataAsString: () => this.text }; },
    setContent(text) { if (!this.ignoreWrites) this.text = text; this.updated = new Date(); } };
}
function memoryCache() {
  const store = new Map();
  return { store,
    get: key => store.has(key) ? store.get(key) : null,
    getAll: keys => Object.fromEntries(keys.filter(k => store.has(k)).map(k => [k, store.get(k)])),
    put: (key, value) => { store.set(key, value); },
    putAll: values => { for (const [k, v] of Object.entries(values)) store.set(k, v); } };
}
function server(files = [], { cache = null } = {}) {
  const calls = { getFiles: 0, searchFiles: 0, getFilesByName: 0 };
  const folder = { getFiles: () => { calls.getFiles++; return iterator(files); },
    searchFiles: () => { calls.searchFiles++; return iterator(files.filter(f => f.name.includes('congbo-'))); },
    getFilesByName: name => { calls.getFilesByName++; return iterator(files.filter(f => f.name === name)); },
    createFile(name, text) {
      const created = file(name, {});
      created.text = text;
      files.push(created);
      return created;
    } };
  let revision = 0;
  const props = new Map();
  const globals = { console,
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { getUuid: () => 'revision-' + ++revision,
      DigestAlgorithm: { MD5: 'md5' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text) => [...require('node:crypto').createHash(alg).update(text).digest()].map(b => b > 127 ? b - 256 : b) } };
  if (cache) {
    globals.CacheService = { getScriptCache: () => cache };
    globals.PropertiesService = { getScriptProperties: () => ({
      getProperty: k => props.has(k) ? props.get(k) : null, setProperty: (k, v) => { props.set(k, v); } }) };
  }
  const context = vm.createContext(globals);
  vm.runInContext(backend, context);
  context.nguoiDung_ = () => ({ taiKhoan: 'teacher', hoTen: 'Tăng Ngọc Phụng' });
  context.goc_ = () => folder;
  const deletedImages = [];
  context.xoaAnhCongBo_ = records => deletedImages.push(...records);
  return { context, files, deletedImages, calls };
}
function publish(context, score = 9.5) {
  const r = record(score);
  r.detail = r.detail.map(([q, selected, answer, correct]) => ({ q, selected, answer, correct }));
  return context.congBoDiem_({ token: 'test', exam, records: [r] });
}

test('grading page and Apps Script syntax are valid', () => {
  new vm.Script(backend);
  const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
    .map(m => m[1]).find(s => s.includes('async function publishResults(opts={})'));
  const checked = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: script, encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stderr);
});

test('republishing 8 -> 9.5 updates score, correct count, answers and timestamp for students', () => {
  const { context } = server([file('congbo-teacher.json', { [exam]: snapshot(oldAt) })]);
  assert.equal(context.traCuuDiem_(lookup).results[0].score, 8);
  const result = publish(context);
  assert.equal(result.verified, true);
  assert.equal(result.count, 1);
  assert.ok(result.revision);
  const actual = context.traCuuDiem_(lookup).results[0];
  assert.equal(actual.score, 9.5);
  assert.equal(actual.correct, 38);
  assert.equal(actual.detail[0][1], 'D');
  assert.equal(actual.detail[0][3], 1);
  assert.equal(actual.at, result.at);
});

test('duplicate Drive files return the newest exam once, regardless of iterator order', () => {
  for (const reverse of [false, true]) {
    const files = [file('congbo-teacher.json', { [exam]: snapshot(oldAt) }),
      file('congbo-teacher.json', { [exam]: snapshot(newAt, 9.5) })];
    const { context } = server(reverse ? files.reverse() : files);
    const results = context.traCuuDiem_(lookup).results;
    assert.equal(results.length, 1);
    assert.equal(results[0].score, 9.5);
    assert.equal(context.dsCongBo_({ token: 'test' }).exams.length, 1);
  }
});

test('republishing updates all duplicate files and preserves other exams', () => {
  const { context, files } = server([
    file('congbo-teacher.json', { [exam]: snapshot(oldAt), 'Bài kiểm tra khác': snapshot(oldAt) }),
    file('congbo-teacher.json', { [exam]: snapshot(newAt) })
  ]);
  publish(context);
  assert.equal(files[0].text, files[1].text);
  assert.equal(JSON.parse(files[0].text).exams[exam].records[0].score, 9.5);
  assert.ok(JSON.parse(files[0].text).exams['Bài kiểm tra khác']);
});

test('unpublishing removes every duplicate copy without resurrecting old scores', () => {
  const { context } = server([file('congbo-teacher.json', { [exam]: snapshot(oldAt) }),
    file('congbo-teacher.json', { [exam]: snapshot(newAt, 9.5) })]);
  context.goCongBo_({ token: 'test', exam });
  assert.equal(context.traCuuDiem_(lookup).results.length, 0);
  assert.equal(context.dsCongBo_({ token: 'test' }).exams.length, 0);
});

test('case and spacing variants update the same exam; other teachers remain separate', () => {
  const { context } = server([
    file('congbo-teacher.json', { ['  ' + exam.toUpperCase() + '  ']: snapshot(oldAt) }),
    file('congbo-other.json', { [exam]: { ...snapshot(oldAt), teacher: 'Giáo viên khác' } })
  ]);
  publish(context);
  const results = context.traCuuDiem_(lookup).results;
  assert.equal(results.length, 2);
  assert.equal(results[0].score, 9.5);
  assert.equal(results[1].teacher, 'Giáo viên khác');
});

test('the result limit is applied after sorting, so older matches cannot hide the newest score', () => {
  const exams = {};
  for (let i = 0; i < 20; i++) exams['Bài ' + i] = snapshot(new Date(Date.UTC(2026, 10, 1, i)).toISOString());
  exams[exam] = snapshot(newAt, 9.5);
  const { context } = server([file('congbo-teacher.json', exams)]);
  const results = context.traCuuDiem_(lookup).results;
  assert.equal(results.length, 15);
  assert.equal(results[0].score, 9.5);
  assert.equal(results[0].exam, exam);
});

test('a failed write is not reported as verified and does not delete previous images', () => {
  const existing = file('congbo-teacher.json', { [exam]: snapshot(oldAt) });
  existing.ignoreWrites = true;
  const { context, deletedImages } = server([existing]);
  assert.throws(() => publish(context), /Chưa xác minh/);
  assert.equal(deletedImages.length, 0);
  assert.equal(context.traCuuDiem_(lookup).results[0].score, 8);
});

function teacherPage(response) {
  const elements = { 'exam-name': { value: exam }, 'publish-status': { hidden: true },
    'publish-btn': { disabled: false } };
  const calls = [], notifications = [];
  const paper = { id: 'paper-1', reviewed: true, studentId: '10130038', code: '2001' };
  const context = vm.createContext({ console, Date, Uint8Array,
    state: { busy: false, demo: false, papers: [paper] },
    $: id => elements[id], window: { confirm: () => true },
    crypto: { getRandomValues: bytes => bytes.fill(1) },
    paperGrade: () => ({ score: 9.5, correct: 38, total: 40, detail: [] }),
    resolvedName: () => 'TRẦN HÀO NGHI', resolvedClass: () => '10CD1', resolvedElective: () => 'TC_MOS_13',
    gradedJpeg: async () => 'jpeg',
    toast: (message, error) => notifications.push({ message, error }),
    wsCall: async payload => { calls.push(payload); return payload.action === 'ws_publish' ? response() : { ok: true }; }
  });
  context.progress = () => { context.state.busy = true; };
  context.endProgress = () => { context.state.busy = false; };
  const clockStart = html.indexOf('function publicationTime(');
  vm.runInContext(html.slice(clockStart, html.indexOf('async function requireLogin()', clockStart)), context);
  const start = html.indexOf('async function publishResults(opts={}){');
  vm.runInContext(html.slice(start, html.indexOf('async function unpublishResults()', start)), context);
  return { context, elements, calls, notifications };
}

test('teacher page reports an old deployment without falsely showing verified success', async () => {
  const { context, elements, notifications } = teacherPage(() => ({ ok: true, count: 1 }));
  await assert.rejects(context.publishResults(), /Apps Script/);
  assert.equal(notifications.length, 0);
  assert.match(elements['publish-status'].textContent, /chưa xác minh/);
  assert.equal(elements['publish-btn'].disabled, false);
  assert.equal(context.state.busy, false);
});

test('teacher cannot double-publish while final server verification is pending', async () => {
  let complete;
  const { context, elements, calls, notifications } = teacherPage(() => new Promise(resolve => { complete = resolve; }));
  const pending = context.publishResults();
  while (!complete) await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.state.busy, true);
  assert.equal(elements['publish-btn'].disabled, true);
  await context.publishResults();
  assert.equal(calls.filter(c => c.action === 'ws_publish').length, 1);
  complete({ ok: true, verified: true, revision: 'new', count: 1, at: newAt });
  await pending;
  assert.equal(notifications.length, 1);
  assert.match(elements['publish-status'].textContent, /9:30|16:30/);
  assert.equal(context.state.busy, false);
});

test('student cards show the newest score first, with teacher and Vietnam update time', async () => {
  let submit;
  const output = { innerHTML: '', querySelectorAll: () => [],
    closest: () => ({ classList: { toggle() {} } }) };
  const elements = { 'lookup-form': { addEventListener: (_, fn) => { submit = fn; } },
    'lookup-message': {}, 'lookup-results': output, 'lookup-submit': {},
    'lookup-name': { value: lookup.ten }, 'lookup-class': { value: lookup.lop } };
  const context = vm.createContext({ Date, document: { getElementById: id => elements[id] },
    send: async () => ({ ok: true, results: [
      { ...record(), exam, teacher: 'GV cũ', at: oldAt },
      { ...record(9.5), exam, teacher: '<GV mới>', at: newAt }
    ] }) });
  const clockStart = html.indexOf('function publicationTime(');
  vm.runInContext(html.slice(clockStart, html.indexOf('async function requireLogin()', clockStart)), context);
  const start = html.indexOf('  const lookupForm =');
  vm.runInContext(html.slice(start, html.indexOf("  document.getElementById('grading-show-password')", start)), context);
  await submit({ preventDefault() {} });
  assert.ok(output.innerHTML.indexOf('9,5') < output.innerHTML.indexOf('>8 điểm'));
  assert.match(output.innerHTML, /&lt;GV mới&gt;/);
  assert.match(output.innerHTML, /Cập nhật:.*16:30/);
  assert.equal(elements['lookup-submit'].disabled, false);
});

test('lookup asks Drive only for published-score files, never lists every image', () => {
  const images = Array.from({ length: 50 }, (_, i) => file('pub-' + i + '.jpg', {}));
  const { context, calls } = server([...images, file('congbo-teacher.json', { [exam]: snapshot(oldAt) })]);
  assert.equal(context.traCuuDiem_(lookup).results[0].score, 8);
  assert.equal(calls.getFiles, 0);
  assert.equal(calls.searchFiles, 1);
});

test('repeated lookups are served from cache, and publishing/unpublishing refreshes it', () => {
  const cache = memoryCache();
  const { context, calls } = server([file('congbo-teacher.json', { [exam]: snapshot(oldAt) })], { cache });
  assert.equal(context.traCuuDiem_(lookup).results[0].score, 8);
  const driveCalls = calls.searchFiles + calls.getFilesByName;
  assert.equal(context.traCuuDiem_(lookup).results[0].score, 8);
  assert.equal(calls.searchFiles + calls.getFilesByName, driveCalls, 'second lookup must not touch Drive');
  publish(context);
  assert.equal(context.traCuuDiem_(lookup).results[0].score, 9.5);
  context.goCongBo_({ token: 'test', exam });
  assert.equal(context.traCuuDiem_(lookup).results.length, 0);
});

test('a newly publishing teacher appears in cached lookups at once', () => {
  const cache = memoryCache();
  const { context } = server([file('congbo-other.json', { 'Bài khác': snapshot(oldAt) })], { cache });
  assert.equal(context.traCuuDiem_(lookup).results.length, 1);
  publish(context);
  assert.equal(context.traCuuDiem_(lookup).results.length, 2);
});

test('large published data is split into cache parts under the per-value limit and read back whole', () => {
  const cache = memoryCache();
  const records = Array.from({ length: 400 }, (_, i) => ({ ...record(8), name: 'Học Sinh Thứ ' + i }));
  records.push(record(8));
  const { context } = server([file('congbo-teacher.json', { [exam]: { at: oldAt, teacher: 'GV', records } })], { cache });
  assert.equal(context.traCuuDiem_(lookup).results[0].score, 8);
  for (const v of cache.store.values()) assert.ok(Buffer.byteLength(v, 'utf8') < 100 * 1024);
  assert.ok([...cache.store.keys()].length > 3);
  assert.equal(context.traCuuDiem_(lookup).results[0].score, 8);
});

test('a broken cache part falls back to Drive instead of failing', () => {
  const cache = memoryCache();
  const { context } = server([file('congbo-teacher.json', { [exam]: snapshot(oldAt) })], { cache });
  context.traCuuDiem_(lookup);
  for (const k of cache.store.keys()) if (k.endsWith('_0')) cache.store.set(k, '{broken');
  assert.equal(context.traCuuDiem_(lookup).results[0].score, 8);
});
