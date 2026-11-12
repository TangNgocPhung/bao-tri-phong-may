const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'Cham_trac_nghiem.html'), 'utf8');
const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const recognition = source.slice(0, source.indexOf('function parseAnswerSheets'));

function setup() {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { value: id === 'builtin-template-select' ? 'tntl' : 'pdf', options: [{}, {}] });
    return elements.get(id);
  };
  const requests = [], downloads = [], anchors = [];
  const state = { papers: [] };
  const context = vm.createContext({
    $, state, URL, Blob, Uint8Array, atob,
    action: fn => fn,
    clone: data => JSON.parse(JSON.stringify(data)),
    fetch: async url => {
      requests.push(url);
      return { ok: true, json: async () => JSON.parse(fs.readFileSync(path.join(root, new URL(url).pathname.replace('/app/', '')), 'utf8')) };
    },
    loadImage: async data => ({ imageData: data }),
    scaledImage: image => image,
    syncTemplateControls: () => { $('template-title').value = state.draft.name; },
    saveTemplate: async () => { state.template = state.draft; state.background = state.draftBackground; },
    updateState() {},
    download: (blob, name) => downloads.push({ blob, name }),
    document: { baseURI: 'https://example.test/app/Cham_trac_nghiem.html', body: { appendChild() {} },
      createElement: () => { const a = { click() {}, remove() {} }; anchors.push(a); return a; } }
  });
  vm.runInContext(recognition, context);
  const begin = source.indexOf('const BUILTIN_TEMPLATES=');
  const end = source.indexOf("$('exam-name')?.addEventListener", begin);
  vm.runInContext(source.slice(begin, end), context);
  return { $, state, context, requests, downloads, anchors };
}

test('grading page module has valid syntax', () => {
  execFileSync(process.execPath, ['--check', '--input-type=module'], { input: source });
});

test('horizontal preset covers 40 unique questions, six ID digits and three code digits', () => {
  const { context } = setup();
  const template = JSON.parse(fs.readFileSync(path.join(root, 'templates/phieu-horizontal-black.json'), 'utf8'));
  context.validateTemplate(template);
  assert.equal(template.grids.find(g => g.kind === 'studentId').columns, 6);
  assert.equal(template.grids.find(g => g.kind === 'code').columns, 3);
  assert.deepEqual(template.grids.filter(g => g.kind === 'answers').flatMap(g => g.keys), Array.from({ length: 40 }, (_, i) => String(i + 1)));
  assert.ok(template.width > template.height);
  assert.equal(template.markers.length, 4);
  assert.ok(fs.readFileSync(path.join(root, 'templates/Form_Horizontal_Black.pdf')).subarray(0, 5).equals(Buffer.from('%PDF-')));
});

test('uploaded preset filenames select their own configuration', () => {
  const { context } = setup();
  for (const file of ['Form_Horizontal_Black.pdf', 'form-horizontal-black.JPG', 'Form Horizontal Black (1).pdf']) {
    assert.equal(context.builtinTemplateForFile(file), 'horizontal');
  }
  assert.equal(context.builtinTemplateForFile('TNTL.pdf'), 'tntl');
  assert.equal(context.builtinTemplateForFile('TNMaker.png'), 'tntl');
  assert.equal(context.builtinTemplateForFile('another-form.pdf'), null);
});

test('using horizontal preset loads its own image and retains the TNTL default', async () => {
  const { $, state, context, requests } = setup();
  assert.match(context.builtinUrl(), /phieu-tntl-2025\.json$/);
  $('builtin-template-select').value = 'horizontal';
  $('builtin-template-select').onchange();
  assert.match($('builtin-tntl').textContent, /ngang/);
  assert.match($('builtin-template-help').textContent, /6 chữ số.*3 chữ số/);
  await $('builtin-tntl').onclick();
  assert.match(requests[0], /phieu-horizontal-black\.json$/);
  assert.match(state.template.name, /Form Horizontal Black/);
  assert.match(state.background.imageData, /^data:image\/jpeg;base64,/);
  const uploaded = { uploaded: true };
  await context.applyBuiltinTemplate(uploaded, 'horizontal');
  assert.equal(state.background, uploaded);
});

test('PDF and image downloads follow the selected preset', async () => {
  const { $, requests, downloads, anchors } = setup();
  $('builtin-template-select').value = 'horizontal';
  await $('builtin-download').onclick();
  assert.equal(anchors[0].href, './templates/Form_Horizontal_Black.pdf');
  assert.equal(anchors[0].download, 'Form_Horizontal_Black.pdf');
  assert.equal(requests.length, 0);
  $('sheet-select').value = 'img';
  await $('builtin-download').onclick();
  assert.equal(downloads[0].name, 'Form_Horizontal_Black.jpg');
  assert.equal(downloads[0].blob.type, 'image/jpeg');
  assert.ok(downloads[0].blob.size > 10000);
  $('builtin-template-select').value = 'tntl';
  $('sheet-select').value = 'pdf';
  await $('builtin-download').onclick();
  assert.equal(anchors[1].href, './templates/Phieu_TLTN.pdf');
});

test('changing template clears previous marker detection before recognition', () => {
  const { state, context } = setup();
  state.papers.push({ reviewed: true, processed: true, markers: [{ x: 9, y: 9 }], answers: { 1: {} }, issues: ['old'] });
  vm.runInContext(source.slice(source.indexOf('function invalidatePapers'), source.indexOf('function syncTemplateControls')), context);
  context.invalidatePapers();
  assert.equal(state.papers[0].markers, undefined);
  assert.equal(state.papers[0].processed, false);
  assert.equal(state.papers[0].reviewed, false);
});
