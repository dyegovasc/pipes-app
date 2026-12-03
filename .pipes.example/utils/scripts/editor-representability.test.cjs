const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const scanner = require('./editor-representability.cjs');

const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'editor-representability', 'cases.json'), 'utf8'));

test('fixture set holds two affected and two unaffected examples for each construct', () => {
  assert.equal(new Set(cases.map((item) => item.id)).size, cases.length);
  for (const construct of Object.keys(scanner.CONSTRUCTS)) {
    assert.ok(cases.filter((item) => item.construct === construct && item.affected).length >= 2, construct + ' affected');
    assert.ok(cases.filter((item) => item.construct === construct && !item.affected).length >= 2, construct + ' unaffected');
  }
  assert.ok(cases.some((item) => item.id === 'pnl-incident-numbered-item' && item.affected));
});

for (const item of cases) {
  test('fixture ' + item.id, () => {
    const found = scanner.scan(item.markdown);
    if (item.affected) {
      assert.equal(found.length, 1, JSON.stringify(found));
      assert.equal(found[0].line, item.line);
      assert.equal(found[0].construct, item.construct);
      assert.ok(found[0].suggestedForm);
    } else {
      assert.deepEqual(found, []);
    }
  });
}

test('line numbers count from 1 at the first line of the text', () => {
  assert.equal(scanner.scan('\n\nCall /api/:id now.')[0].line, 3);
});

test('isProjectRecord accepts only prefixed files in the eight areas', () => {
  assert.equal(scanner.isProjectRecord('/ws/.pipes/project/04-plans/plan-001-x.md'), true);
  assert.equal(scanner.isProjectRecord('.pipes/project/00-notes/note-a.md'), true);
  assert.equal(scanner.isProjectRecord('/ws/.pipes/project/04-plans/config.md'), false);
  assert.equal(scanner.isProjectRecord('/ws/.pipes/project/04-plans/readme.md'), false);
  assert.equal(scanner.isProjectRecord('/ws/docs/04-plans/plan-001.md'), false);
  assert.equal(scanner.isProjectRecord('/ws/.pipes/project/04-plans/plan-001.txt'), false);
  assert.equal(scanner.isProjectRecord('/ws/.pipes/utils/rules/rule-a.md'), false);
  assert.equal(scanner.isProjectRecord(''), false);
});

test('findingLevel is an error only for a valid created date after a valid cutover date', () => {
  assert.equal(scanner.findingLevel('2026-12-04', '2026-12-03'), 'error');
  assert.equal(scanner.findingLevel('2026-12-03', '2026-12-03'), 'warning');
  assert.equal(scanner.findingLevel('2026-12-02', '2026-12-03'), 'warning');
  assert.equal(scanner.findingLevel(undefined, '2026-12-03'), 'warning');
  assert.equal(scanner.findingLevel('not a date', '2026-12-03'), 'warning');
  assert.equal(scanner.findingLevel('2026-02-31', '2026-01-01'), 'warning');
  assert.equal(scanner.findingLevel('2026-12-04', null), 'warning');
  assert.equal(scanner.findingLevel('2026-12-04', 'invalid'), 'warning');
});

function pipeRoot(withRule = true, name = '.pipes') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-repr-'));
  const root = path.join(base, name);
  fs.mkdirSync(path.join(root, 'utils', 'rules'), { recursive: true });
  if (withRule) fs.writeFileSync(path.join(root, 'utils', 'rules', 'rule-editor-representable-markdown.md'), '---\ntitle: x\n---\n');
  return root;
}

test('ensureCutoverDate writes the local date once and never changes it', () => {
  const root = pipeRoot();
  const first = scanner.ensureCutoverDate(root, new Date(2026, 11, 3, 12));
  assert.equal(first.written, true);
  assert.equal(scanner.readCutoverDate(root), '2026-12-03');
  const second = scanner.ensureCutoverDate(root, new Date(2027, 0, 9, 12));
  assert.equal(second.written, false);
  assert.equal(scanner.readCutoverDate(root), '2026-12-03');
});

test('ensureCutoverDate never writes in the starter or without the rule', () => {
  const starter = pipeRoot(true, '.pipes.example');
  assert.equal(scanner.ensureCutoverDate(starter).written, false);
  assert.equal(fs.existsSync(path.join(starter, 'utils', 'state', 'editor-representability.json')), false);
  const bare = pipeRoot(false);
  assert.equal(scanner.ensureCutoverDate(bare).written, false);
  assert.equal(fs.existsSync(path.join(bare, 'utils', 'state')), false);
});

test('ensureCutoverDate keeps an invalid file and readCutoverDate ignores it', () => {
  const root = pipeRoot();
  fs.mkdirSync(path.join(root, 'utils', 'state'), { recursive: true });
  const file = path.join(root, 'utils', 'state', 'editor-representability.json');
  fs.writeFileSync(file, '{ "cutoverDate": "soon" }');
  assert.equal(scanner.readCutoverDate(root), null);
  assert.equal(scanner.ensureCutoverDate(root).written, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "cutoverDate": "soon" }');
});

test('a table row is read for the pipe construct before inline code is masked', () => {
  const found = scanner.scan('| a | b |\n| --- | --- |\n| `x | y` | `z` |');
  assert.deepEqual(found.map((item) => [item.line, item.construct]), [[3, 'pipe-in-table-code']]);
});

test('a hard break at the end of a paragraph, a heading, or a table row is not reported', () => {
  assert.deepEqual(scanner.scan('Text  \n\nNext'), []);
  assert.deepEqual(scanner.scan('# Heading  \nText'), []);
});

test('an empty text gives no finding', () => {
  assert.deepEqual(scanner.scan(''), []);
});

// Masks whose wrapper the editor itself shows as an affected part (HTML comments, autolinks, and the comment
// directives outside the app), so they cannot be in the shared fixture set. They are scanner-only cases.
const MASKED = {
  'html comment block': '<!--\n5. Five\n/api/:id\n-->',
  'html comment inline': 'Text <!-- a:b --> text.',
  'autolink': 'See <https://example.com/x:y> for details.',
  'selection directive': 'Text :selection[review a:b]{commentIds="comment-1"} end.',
  'comments block': ':selection[review this]{commentIds="comment-1"}\n\n::::comments\n\n:::comment{id="comment-1"}\n\nCheck /api/:id and catalogue:pin\n\n3. Not a list\n\n    Not code\n\n:::\n\n::::',
};

for (const [name, markdown] of Object.entries(MASKED)) {
  test('mask: ' + name, () => {
    assert.deepEqual(scanner.scan(markdown), []);
  });
}
