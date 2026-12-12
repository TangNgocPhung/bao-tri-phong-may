const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '..', 'Cham_trac_nghiem.html'), 'utf8');
const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const helpers = source.slice(source.indexOf('const PAPER_FLAG_LABELS='), source.indexOf('function renderResults('));

function load(keys, maxScore = '10', scores = {}) {
  const context = vm.createContext({ Number, String, Object });
  context.resolvedClass = p => p.className || '';
  context.resolvedName = p => p.name || '';
  vm.runInContext(helpers, context);
  context.$ = id => ({ value: id === 'max-score' ? maxScore : '' });
  context.keysOf = () => new Map(Object.entries(keys));
  context.paperGrade = p => ({ score: p.id in scores ? scores[p.id] : null });
  return context;
}
const ok = v => ({ value: v, status: 'ok' });
const key = { '1': { answer: 'A' }, '2': { answer: 'B' }, '3': { answer: 'C' } };

test('status filter offers the five new searches', () => {
  for (const v of ['blank', 'multiple', 'below5', 'nocode', 'nosbd'])
    assert.ok(html.includes('<option value="' + v + '">'), v);
  assert.ok(source.includes('&&paperMatchesFilter(p,filter));'));
});

test('flags blank and double-marked answers within the answer key', () => {
  const c = load({ '0101': key });
  const base = { processed: true, code: '0101', studentId: '12000454' };
  const clean = { ...base, answers: { 1: ok('A'), 2: ok('B'), 3: ok('C'), 40: { value: '', status: 'blank' } } };
  const blank = { ...base, answers: { 1: ok('A'), 2: { value: '', status: 'blank' }, 3: ok('C') } };
  const faint = { ...base, answers: { 1: ok('A'), 2: { value: '', status: 'faint' }, 3: ok('C') } };
  const double = { ...base, answers: { 1: { value: '', status: 'multiple' }, 2: ok('B'), 3: ok('C') } };
  const fixed = { ...base, answers: { 1: { value: 'D', status: 'manual' }, 2: ok('B'), 3: ok('C') } };
  assert.equal(c.paperFlag(clean, 'blank'), false, 'questions outside the key are ignored');
  assert.equal(c.paperFlag(blank, 'blank'), true);
  assert.equal(c.paperFlag(faint, 'blank'), true);
  assert.equal(c.paperFlag(double, 'blank'), false);
  assert.equal(c.paperFlag(double, 'multiple'), true);
  assert.equal(c.paperFlag(fixed, 'multiple'), false, 'a corrected answer no longer counts');
  assert.equal(c.paperFlag({ ...blank, processed: false }, 'blank'), false);
});

test('flags scores below half the scale', () => {
  const c = load({}, '10', { a: 4.75, b: 5, n: null });
  assert.equal(c.paperFlag({ id: 'a', processed: true }, 'below5'), true);
  assert.equal(c.paperFlag({ id: 'b', processed: true }, 'below5'), false);
  assert.equal(c.paperFlag({ id: 'n', processed: true }, 'below5'), false);
  const c100 = load({}, '100', { a: 45 });
  assert.equal(c100.paperFlag({ id: 'a', processed: true }, 'below5'), true);
});

test('flags missing or partly unread exam code and student number', () => {
  const c = load({});
  const p = (code, studentId) => ({ processed: true, code, studentId, answers: {} });
  assert.equal(c.paperFlag(p('', '12000454'), 'nocode'), true);
  assert.equal(c.paperFlag(p('01?1', '12000454'), 'nocode'), true);
  assert.equal(c.paperFlag(p('0111', '12000454'), 'nocode'), false);
  assert.equal(c.paperFlag(p('0111', '????????'), 'nosbd'), true);
  assert.equal(c.paperFlag(p('0111', ''), 'nosbd'), true);
  assert.equal(c.paperFlag(p('0111', '12000454'), 'nosbd'), false);
  assert.equal(c.paperMatchesFilter(p('', ''), 'all'), true);
});

test('error report lists each faulty paper once with its problems, sorted by class and SBD', () => {
  const c = load({ '0101': key }, '10', { a: 4.5, b: 8, c: 9 });
  const base = { processed: true, code: '0101', answers: { 1: ok('A'), 2: ok('B'), 3: ok('C') } };
  const papers = [
    { ...base, id: 'b', className: '12B3', studentId: '200', name: 'B',
      answers: { 1: { value: '', status: 'multiple' }, 2: { value: '', status: 'blank' }, 3: { value: '', status: 'blank' } } },
    { ...base, id: 'c', className: '12B3', studentId: '100', name: 'Clean' },
    { ...base, id: 'a', className: '12B1', studentId: '', name: 'A', reviewed: true },
  ];
  const { rows, summaryRows, count } = c.errorReportRows(papers);
  assert.equal(count, 2);
  assert.equal(rows.length, 3);
  assert.deepEqual([...rows[1]], [1, '12B1', '', 'A', '0101', 4.5, 'Có', '', '', 'x', '', 'x', 'Dưới 5 điểm; Thiếu SBD', '']);
  assert.deepEqual([...rows[2]].slice(0, 9), [2, '12B3', '200', 'B', '0101', 8, 'Chưa', '2, 3', '1']);
  assert.equal(rows[2][12], 'Không tô 2 câu; Tô trùng 1 câu');
  assert.deepEqual([...summaryRows.slice(1)].map(r => r[1]), [1, 1, 1, 0, 1, 2, 3]);
  assert.ok(html.includes("$('export-errors-btn').onclick=action(exportErrorPapers);"));
});
