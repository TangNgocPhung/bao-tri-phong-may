const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const baseHtml = fs.readFileSync(path.join(root, 'Cham_trac_nghiem.html'), 'utf8');
const wrapperHtml = fs.readFileSync(path.join(root, 'Cham_trac_nghiem_nhandang.html'), 'utf8');
const horizontalTemplate = JSON.parse(fs.readFileSync(path.join(root, 'templates/phieu-horizontal-black.json'), 'utf8'));

function extractModuleSource(html) {
  return html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
}

function buildWrappedSource() {
  const baseSource = extractModuleSource(baseHtml);
  const patternLiteral = wrapperHtml.match(/const pattern=(\/[\s\S]*?\/);/)[1];
  const replacement = wrapperHtml.match(/source\.replace\(pattern,`([\s\S]*?)`\);/)[1];
  const pattern = vm.runInNewContext(patternLiteral);
  assert.ok(pattern.test(baseSource), 'wrapper regex must match pixelDarkness in Cham_trac_nghiem.html');
  return baseSource.replace(pattern, replacement);
}

function loadRecognitionContext(moduleSource) {
  const recognition = moduleSource.slice(0, moduleSource.indexOf('function parseAnswerSheets'));
  const context = vm.createContext({ Math, Array, Set, Number, String, Error, Int32Array, Uint8Array, Object });
  vm.runInContext(recognition, context);
  return context;
}

function makeImage(width, height, bg = [250, 250, 250]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

function setPixel(img, x, y, rgb) {
  const px = Math.round(x), py = Math.round(y);
  if (px < 0 || py < 0 || px >= img.width || py >= img.height) return;
  const i = (py * img.width + px) * 4;
  img.data[i] = rgb[0];
  img.data[i + 1] = rgb[1];
  img.data[i + 2] = rgb[2];
}

function drawRing(img, cx, cy, rInner, rOuter, rgb) {
  const bound = Math.ceil(rOuter + 1);
  for (let dy = -bound; dy <= bound; dy++) {
    for (let dx = -bound; dx <= bound; dx++) {
      const d = Math.hypot(dx, dy);
      if (d >= rInner && d <= rOuter) setPixel(img, cx + dx, cy + dy, rgb);
    }
  }
}

function drawDisc(img, cx, cy, radius, rgb) {
  drawRing(img, cx, cy, 0, radius, rgb);
}

function drawRect(img, x0, y0, x1, y1, rgb) {
  for (let y = Math.floor(y0); y <= Math.ceil(y1); y++) {
    for (let x = Math.floor(x0); x <= Math.ceil(x1); x++) {
      setPixel(img, x, y, rgb);
    }
  }
}

test('wrapper page patches pixelDarkness cleanly with valid syntax and preserves registration functions', () => {
  const wrapped = buildWrappedSource();
  execFileSync(process.execPath, ['--check', '--input-type=module'], { input: wrapped });
  for (const fn of ['function detectMarkers', 'function pageMap', 'function alignGrid', 'function classify', 'function recognize']) {
    assert.ok(wrapped.includes(fn), `wrapped script must retain ${fn}`);
  }
});

for (const [label, source] of [
  ['Cham_trac_nghiem.html', extractModuleSource(baseHtml)],
  ['Cham_trac_nghiem_nhandang.html', buildWrappedSource()],
]) {
  test(`${label}: empty bubble with thick black border and tight gridlines scores near zero`, () => {
    const ctx = loadRecognitionContext(source);
    const img = makeImage(100, 100, [252, 252, 252]);
    // Thick black circle ring at radius 8..10 (overlapping outer sampling ring 1.32*6.5..1.7*6.5 = 8.6..11.0)
    drawRing(img, 50, 50, 7.6, 10.2, [35, 35, 35]);
    // Tight vertical gridlines like SBD / Code columns on Form Horizontal Black
    drawRect(img, 41, 35, 42, 65, [40, 40, 40]);
    drawRect(img, 58, 35, 59, 65, [40, 40, 40]);
    const score = ctx.pixelDarkness(img, (x, y) => ({ x, y }), 50, 50, 6.5);
    assert.ok(score < 0.05, `expected empty bubble score < 0.05, got ${score}`);
  });

  test(`${label}: pencil and colored pen fills are detected accurately even with dark borders`, () => {
    const ctx = loadRecognitionContext(source);
    const inks = [
      ['medium pencil', [130, 130, 130]],
      ['dark pencil', [75, 75, 75]],
      ['blue ballpoint', [60, 100, 205]],
      ['light blue pen', [150, 205, 242]],
      ['red pen', [225, 85, 90]],
      ['bright green pen', [115, 210, 125]],
    ];
    for (const [name, rgb] of inks) {
      const img = makeImage(100, 100, [250, 250, 250]);
      drawRing(img, 50, 50, 7.6, 10.2, [35, 35, 35]);
      drawRect(img, 41, 35, 42, 65, [40, 40, 40]);
      drawRect(img, 58, 35, 59, 65, [40, 40, 40]);
      drawDisc(img, 50, 50, 6.2, rgb);
      const score = ctx.pixelDarkness(img, (x, y) => ({ x, y }), 50, 50, 6.5);
      assert.ok(score >= 0.3, `expected ${name} score >= 0.3, got ${score}`);
    }
  });

  test(`${label}: full Form Horizontal Black recognition reads SBD, code and answers without false multiple marks`, () => {
    const ctx = loadRecognitionContext(source);
    const tpl = JSON.parse(JSON.stringify(horizontalTemplate));
    delete tpl.imageData;
    const img = makeImage(tpl.width, tpl.height, [252, 252, 252]);

    const expectedSbd = '101506';
    const expectedCode = '109';
    const expectedAnswers = {
      1: 'A', 2: 'C', 3: 'D', 4: 'C', 5: 'B',
      6: 'C', 7: 'B', 8: 'B', 9: 'A', 10: 'C',
      11: 'A', 12: 'C', 13: 'B', 14: 'A', 15: 'B',
      16: 'B', 17: 'A', 18: 'D', 19: 'D', 20: 'C',
    };

    // Draw dark bubble outlines, tight SBD/code gridlines, and student marks (pencil + blue pen mix)
    for (const g of tpl.grids) {
      const isCodeGrid = g.kind !== 'answers';
      const stepX = g.columns > 1 ? (g.x2 - g.x1) / (g.columns - 1) : 18;
      const stepY = g.rows > 1 ? (g.y2 - g.y1) / (g.rows - 1) : 25;
      if (isCodeGrid) {
        for (let c = 0; c <= g.columns; c++) {
          const x = g.x1 - stepX / 2 + c * stepX;
          drawRect(img, x, g.y1 - stepY / 2, x + 1, g.y2 + stepY / 2, [40, 40, 40]);
        }
        for (let r = 0; r <= g.rows; r++) {
          const y = g.y1 - stepY / 2 + r * stepY;
          drawRect(img, g.x1 - stepX / 2, y, g.x2 + stepX / 2, y + 1, [40, 40, 40]);
        }
      }
      for (const p of ctx.gridPoints(g)) {
        drawRing(img, p.x, p.y, isCodeGrid ? 7.0 : 8.0, isCodeGrid ? 8.6 : 9.8, [30, 30, 30]);
        const filled = g.kind === 'answers'
          ? expectedAnswers[g.keys[p.r]] === g.options[p.c]
          : (g.kind === 'studentId' ? expectedSbd : expectedCode)[p.c] === String(p.r);
        if (filled) {
          const ink = (p.r + p.c) % 3 === 0 ? [70, 115, 215] : [115, 115, 115];
          drawDisc(img, p.x, p.y, 6.2, ink);
        }
      }
    }

    const corners = [
      { x: 0, y: 0 },
      { x: tpl.width - 1, y: 0 },
      { x: tpl.width - 1, y: tpl.height - 1 },
      { x: 0, y: tpl.height - 1 },
    ];
    const result = ctx.recognize(img, tpl, corners, 0.24, null);
    assert.equal(result.studentId, expectedSbd);
    assert.equal(result.code, expectedCode);
    for (const [q, ans] of Object.entries(expectedAnswers)) {
      assert.equal(result.answers[q].value, ans, `Q${q} mismatch`);
      assert.equal(result.answers[q].status, 'ok', `Q${q} status should be ok`);
    }
    for (let q = 21; q <= 40; q++) {
      assert.equal(result.answers[String(q)].status, 'blank', `unanswered Q${q} should be blank`);
    }
    assert.equal(result.issues.filter(i => i.status === 'multiple').length, 0);
  });
}

test('recognize reports per-grid offsets and the review overlay applies them', () => {
  const source = extractModuleSource(baseHtml);
  const ctx = loadRecognitionContext(source);
  const tpl = ctx.defaultTemplate();
  tpl.radius = 7; // same bubble size as the printed TNTL sheet
  const img = makeImage(tpl.width, tpl.height, [250, 250, 250]);
  const shiftX = 3, shiftY = 5;
  for (const g of tpl.grids.filter(g => g.id === 'part1')) {
    for (const p of ctx.gridPoints(g)) {
      drawRing(img, p.x + shiftX, p.y + shiftY, 8.0, 9.8, [30, 30, 30]);
      if (p.c === p.r % 4) drawDisc(img, p.x + shiftX, p.y + shiftY, 6.2, [90, 90, 90]);
    }
  }
  const corners = [
    { x: 0, y: 0 }, { x: tpl.width - 1, y: 0 },
    { x: tpl.width - 1, y: tpl.height - 1 }, { x: 0, y: tpl.height - 1 },
  ];
  const result = ctx.recognize(img, tpl, corners, 0.24, null);
  const o = result.offsets.part1;
  assert.ok(o, 'recognize must report the offset used for each grid');
  assert.ok(Math.abs(o.dx - shiftX) <= 1 && Math.abs(o.dy - shiftY) <= 1, `offset ${o.dx},${o.dy} should track the printed shift ${shiftX},${shiftY}`);
  // paintOverlay must draw where recognize read, i.e. grid point + offset.
  assert.match(baseHtml, /const off=p\.offsets\?\.\[g\.id\]\|\|\{dx:0,dy:0\};for\(const pt of gridPoints\(g\)\)\{const raw=map\(pt\.x\+off\.dx,pt\.y\+off\.dy\)/);
});

test('a missing printed square is not replaced by the neighbouring square 35 units below it', () => {
  const ctx = loadRecognitionContext(extractModuleSource(baseHtml));
  const markers = vm.runInContext('BUILTIN_MARKERS', ctx);
  const squares = vm.runInContext('BUILTIN_SQUARES', ctx);
  const img = makeImage(1000, 1414, [250, 250, 250]);
  const block = (cx, cy, half) => drawRect(img, cx - half, cy - half, cx + half, cy + half, [30, 30, 30]);
  for (const [x, y] of markers) block(x, y, 12);
  const missing = squares.find(([x, y]) => x === 294 && y === 751);
  assert.ok(missing, 'the layout lists a square at 294,751');
  for (const [x, y] of squares) if (x !== 294 || y !== 751) block(x, y, 7);
  const canvas = { width: img.width, height: img.height, getContext: () => ({ getImageData: () => img }) };
  const found = ctx.detectMarkers(canvas, markers);
  assert.ok(found && found.length > 10, 'markers must be detected');
  assert.equal(found.some(e => e.rx === 294 && e.ry === 751), false, 'the undetectable square must stay unmatched');
  const below = found.find(e => e.rx === 294 && e.ry === 786);
  assert.ok(below, 'the square below keeps its own match');
  assert.ok(Math.hypot(below.x - 294, below.y - 786) < 2, 'and it is matched to itself');
  for (const e of found.slice(4)) assert.ok(Math.hypot(e.x - e.rx, e.y - e.ry) < 2, `square ${e.rx},${e.ry} matched to the wrong blob`);
});

test('grey, speckled scanned squares are still found by trying a higher threshold', () => {
  // Real scans (10_TC2 trang 6, 7, 24…) print the black squares as a grey halftone around luminance 110:
  // at the old fixed threshold 120 they broke into specks and the page was mapped onto the wrong squares.
  const ctx = loadRecognitionContext(extractModuleSource(baseHtml));
  const markers = vm.runInContext('BUILTIN_MARKERS', ctx);
  const squares = vm.runInContext('BUILTIN_SQUARES', ctx);
  const img = makeImage(1000, 1414, [250, 250, 250]);
  drawRect(img, 100, 480, 900, 1300, [205, 205, 205]); // light shading of the answer area, as on the printed sheet
  const speckled = (cx, cy, half) => {
    for (let y = Math.round(cy - half); y <= Math.round(cy + half); y++)
      for (let x = Math.round(cx - half); x <= Math.round(cx + half); x++)
        setPixel(img, x, y, (x + y) % 2 ? [90, 90, 90] : [140, 140, 140]);
  };
  for (const [x, y] of markers) speckled(x, y, 12);
  for (const [x, y] of squares) speckled(x, y, 7);
  const canvas = { width: img.width, height: img.height, getContext: () => ({ getImageData: () => img }) };
  const found = ctx.detectMarkers(canvas, markers);
  assert.ok(found, 'the four corner squares must be found');
  found.slice(0, 4).forEach((e, i) => assert.ok(Math.hypot(e.x - markers[i][0], e.y - markers[i][1]) < 2, `corner ${i} found at ${e.x},${e.y}`));
  assert.ok(found.length - 4 >= squares.length * .5, 'most inner squares are matched too');
});

test('a corner rebuilt outside the image means a wrong square was picked: no page map instead of a wrong one', () => {
  const ctx = loadRecognitionContext(extractModuleSource(baseHtml));
  const markers = vm.runInContext('BUILTIN_MARKERS', ctx);
  const img = makeImage(1000, 1414, [250, 250, 250]);
  const block = (cx, cy, half) => drawRect(img, cx - half, cy - half, cx + half, cy + half, [30, 30, 30]);
  // Both left corner squares lost; the big square half-way down the left edge is the nearest one to the top-left corner.
  block(markers[1][0], markers[1][1], 12);
  block(markers[2][0], markers[2][1], 12);
  block(61.5, 443.5, 12);
  block(936.5, 443, 12);
  const canvas = { width: img.width, height: img.height, getContext: () => ({ getImageData: () => img }) };
  assert.equal(ctx.detectMarkers(canvas, markers), null);
});

test('papers recognised or saved by an older version re-detect their page squares', () => {
  const ctx = loadRecognitionContext(extractModuleSource(baseHtml));
  const calls = [];
  ctx.detectMarkers = () => { calls.push(1); return 'fresh'; };
  const page = extractModuleSource(baseHtml);
  const start = page.indexOf('const MARKERS_VERSION');
  const end = page.indexOf('function recognizePaper');
  assert.ok(start > 0 && end > start, 'ensureMarkers must exist before recognizePaper');
  vm.runInContext(page.slice(start, end), ctx);
  const t = { markers: [[0, 0]] };
  const old = { markers: 'stale', manualCorners: false };
  ctx.ensureMarkers(old, t);
  assert.equal(old.markers, 'fresh', 'markers saved by an older version are replaced');
  ctx.ensureMarkers(old, t);
  assert.equal(calls.length, 1, 'current markers are not detected again');
  const manual = { markers: 'keep', manualCorners: true };
  ctx.ensureMarkers(manual, t);
  assert.equal(manual.markers, 'keep', 'manual corners are left alone');
  assert.match(page, /function paintOverlay\(p,ctx\)\{ensureMarkers\(p,state\.template\);if\(p\.offsetsVersion!==MARKERS_VERSION\)refreshOffsets\(p,state\.template\);/);
  assert.match(page, /found\.readVersion!==MARKERS_VERSION&&!found\.note/);
  assert.match(page, /function recognizePaper\(p\)\{const t=state\.template;ensureMarkers\(p,t\);/);
});

test('the batch re-recognise button reads every paper again, including confirmed ones, after a warning', () => {
  const page = extractModuleSource(baseHtml);
  assert.match(baseHtml, /id="regrade-btn"/);
  const body = page.slice(page.indexOf('async function regradeAll'), page.indexOf('async function gradeAll'));
  assert.ok(body.includes('confirm('), 'must warn before overwriting confirmed papers');
  assert.ok(!/if\(p\.reviewed\)continue/.test(body), 'confirmed papers are not skipped');
  assert.ok(body.includes('p.markers=undefined') && body.includes('recognizePaper(p)'), 'squares are detected again, then the paper is read');
  assert.match(page, /\$\('regrade-btn'\)\.onclick=action\(regradeAll\)/);
  assert.match(page, /\$\('regrade-btn'\)\.disabled=!n\|\|!state\.keys\.size\|\|state\.busy/);
});

test('regradeAll reads every paper again, warns about edited ones and stops when cancelled', async () => {
  const page = extractModuleSource(baseHtml);
  const fn = page.slice(page.indexOf('async function regradeAll'), page.indexOf('async function gradeAll'));
  function run(confirmResult) {
    const log = { confirm: [], read: [], toast: [], view: [], updated: 0 };
    const papers = [
      { fileName: 'a', reviewed: true, answers: {}, markers: 'old' },
      { fileName: 'b', reviewed: false, answers: { 1: { status: 'manual' } }, markers: 'old' },
      { fileName: 'c', reviewed: false, answers: { 1: { status: 'ok' } }, markers: 'old' },
      { fileName: 'd', reviewed: false, answers: {}, manualCorners: true, markers: 'hand' },
      { fileName: 'e', reviewed: false, answers: {}, broken: true },
    ];
    const context = vm.createContext({
      Object, Promise, state: { keys: new Map([['1', {}]]), papers },
      confirm: msg => { log.confirm.push(msg); return confirmResult; },
      progress() {}, endProgress() {}, pause: () => Promise.resolve(),
      ensurePaperImage: async p => { if (p.broken) throw Error('no image'); },
      recognizePaper: p => { log.read.push([p.fileName, p.markers]); },
      updateState: () => { log.updated++; }, showView: v => log.view.push(v),
      toast: (m, e) => log.toast.push([m, e]),
    });
    vm.runInContext(fn, context);
    return context.regradeAll().then(() => log);
  }
  return run(true).then(async log => {
    assert.equal(log.confirm.length, 1);
    assert.match(log.confirm[0], /5 bài/);
    assert.match(log.confirm[0], /2 bài đã xác nhận hoặc sửa tay/);
    assert.deepEqual(log.read.map(r => r[0]), ['a', 'b', 'c', 'd'], 'every paper with an image is read, confirmed or not');
    assert.deepEqual(Object.fromEntries(log.read), { a: undefined, b: undefined, c: undefined, d: 'hand' }, 'page squares are detected again except for manual corners');
    assert.equal(log.updated, 1);
    assert.deepEqual(log.view, ['results']);
    assert.match(log.toast[0][0], /Đã nhận dạng lại 4 bài; 1 bài không tải được ảnh/);
    assert.equal(log.toast[0][1], true);
    const cancelled = await run(false);
    assert.deepEqual(cancelled.read, [], 'nothing is read when the teacher cancels');
    assert.equal(cancelled.updated, 0);
  });
});

test('review dialog steps to the previous and next paper and keeps the edited fields', async () => {
  const page = extractModuleSource(baseHtml);
  assert.match(baseHtml, /id="review-prev"[\s\S]*id="review-pos"[\s\S]*id="review-next"/);
  const fn = page.slice(page.indexOf('async function reviewStep'), page.indexOf('const stepAction'));
  const papers = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const log = [];
  const context = vm.createContext({
    state: { papers, active: papers[1], busy: false },
    storeReviewFields: () => log.push('store'), updateState: () => log.push('update'),
    reviewPaper: async id => { log.push('open ' + id); context.state.active = papers.find(p => p.id === id); },
  });
  vm.runInContext(fn, context);
  await context.reviewStep(1);
  assert.deepEqual(log, ['store', 'update', 'open c']);
  log.length = 0;
  await context.reviewStep(1);
  assert.deepEqual(log, [], 'no paper after the last one');
  await context.reviewStep(-1); await context.reviewStep(-1);
  assert.deepEqual(log.filter(l => l.startsWith('open')), ['open b', 'open a']);
  log.length = 0;
  await context.reviewStep(-1);
  assert.deepEqual(log, [], 'no paper before the first one');
  context.state.busy = true;
  await context.reviewStep(1);
  assert.deepEqual(log, [], 'ignored while a paper is loading');
  assert.match(page, /\$\('review-pos'\)\.textContent=\(idx\+1\)\+' \/ '\+state\.papers\.length/);
  assert.match(page, /event\.key!=='ArrowLeft'&&event\.key!=='ArrowRight'/);
});

test('confirming a paper moves on to the next unconfirmed paper instead of closing the dialog', () => {
  const page = extractModuleSource(baseHtml);
  const fn = page.slice(page.indexOf('function nextUnconfirmed'), page.indexOf("$('confirm-paper').onclick"));
  const mk = flags => flags.map((reviewed, i) => ({ id: 'p' + i, reviewed }));
  const context = vm.createContext({ state: { papers: mk([false, true, false, true, false]) } });
  vm.runInContext(fn, context);
  const [a, b, c, d, e] = context.state.papers;
  assert.equal(context.nextUnconfirmed(a), c, 'skips confirmed papers');
  assert.equal(context.nextUnconfirmed(c), e);
  assert.equal(context.nextUnconfirmed(e), a, 'wraps around to the first unconfirmed paper');
  a.reviewed = true; c.reviewed = true; e.reviewed = true;
  assert.equal(context.nextUnconfirmed(c), undefined, 'nothing left once every paper is confirmed');
  const handler = page.slice(page.indexOf("$('confirm-paper').onclick"), page.indexOf("$('confirm-paper').onclick") + 1400);
  assert.match(handler, /p\.reviewed=true;updateState\(\);/);
  assert.match(handler, /next=nextUnconfirmed\(p\);if\(next\)\{await reviewPaper\(next\.id\);/);
  assert.match(handler, /else\{\$\('review-dialog'\)\.close\(\);toast\(done\+' Đã xác nhận hết/);
});
