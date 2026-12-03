const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const {
  defaultMarkdownFiles,
  findRawHtml,
  inspectMarkdown,
  validateMarkdownFiles,
} = require('./validate-pure-markdown.cjs');

test('rejects renderable HTML and HTML-like JSX', () => {
  const source = [
    '# Invalid',
    '<br>',
    '<section class="notice">',
    'content',
    '</section>',
    '<Widget enabled />',
    '<Layout.Header compact={true}>',
    '<!doctype html>',
    '<![CDATA[raw]]>',
    '<>',
    '</>',
  ].join('\n');
  assert.deepEqual(
    findRawHtml(source).map((item) => item.markup),
    ['<br>', '<section class="notice">', '</section>', '<Widget enabled />', '<Layout.Header compact={true}>', '<!doctype html>', '<![CDATA[raw]]>', '<>', '</>'],
  );
});

test('allows literal examples only in code and preserves Markdown autolinks and comments', () => {
  const source = [
    'Use `<br>` only as a literal example.',
    '',
    '```html',
    '<div>literal</div>',
    '```',
    '',
    '<https://example.com>',
    '<user@example.com>',
    '<!-- pipes-notebook:start -->',
  ].join('\n');
  assert.deepEqual(findRawHtml(source), []);
});

test('detects multiline tags with exact source locations', () => {
  const source = [
    '# Invalid',
    '<div',
    '  class="notice">',
    'content',
  ].join('\n');
  assert.deepEqual(findRawHtml(source), [{
    line: 2,
    column: 1,
    markup: '<div class="notice">',
    type: 'html-element',
    suggestedForm: 'paragraphs, headings, or lists',
    newMatch: false,
  }]);
});

test('current staged Markdown and generated discovery surfaces contain no renderable raw HTML', () => {
  const root = path.resolve(__dirname, '..', '..');
  assert.deepEqual(validateMarkdownFiles(defaultMarkdownFiles(root)), []);
});

test('reports tag names that are not ASCII with line, column, and the suggested form', () => {
  const found = findRawHtml('Text\nUse <mês> and </mês> and <mês anterior> here.');
  assert.deepEqual(found.map((item) => [item.line, item.column, item.markup, item.type, item.newMatch]), [
    [2, 5, '<mês>', 'placeholder-tag', true],
    [2, 15, '</mês>', 'placeholder-tag', true],
    [2, 26, '<mês anterior>', 'placeholder-tag', true],
  ]);
  assert.ok(found.every((item) => item.suggestedForm === 'put the text in inline code'));
});

test('still reports every tag that the ASCII pattern reported, as a known match', () => {
  const found = findRawHtml('<foo_bar>\n<foo.bar>\n<a:b>\n<br>\n<Widget enabled />');
  assert.deepEqual(found.map((item) => item.markup), ['<foo_bar>', '<foo.bar>', '<a:b>', '<br>', '<Widget enabled />']);
  assert.ok(found.every((item) => item.newMatch === false));
  assert.deepEqual(found.map((item) => item.type), ['placeholder-tag', 'placeholder-tag', 'placeholder-tag', 'html-element', 'placeholder-tag']);
  assert.equal(found[3].suggestedForm, 'a blank line that starts a new paragraph');
});

test('tag names that are not ASCII are masked in inline code, fenced code, and comments', () => {
  assert.deepEqual(findRawHtml('Use `<mês>` here.\n\n```\n<mês>\n```\n\n<!-- <mês> -->'), []);
});

function recordWith(created) {
  return ['---', 'title: Note', created ? 'created: ' + created : 'x: y', '---', 'Use <mês> here.'].join('\n');
}

function workspace(cutover) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pure-markdown-'));
  const root = path.join(base, '.pipes');
  fs.mkdirSync(path.join(root, 'project', '00-notes'), { recursive: true });
  if (cutover) {
    fs.mkdirSync(path.join(root, 'utils', 'state'), { recursive: true });
    fs.writeFileSync(path.join(root, 'utils', 'state', 'editor-representability.json'), JSON.stringify({ cutoverDate: cutover }));
  }
  return root;
}

test('a new tag match is an error only in a project record created after the cutover date', () => {
  const root = workspace('2026-01-01');
  const record = path.join(root, 'project', '00-notes', 'note-001-a.md');
  const levels = (created) => inspectMarkdown(recordWith(created), { path: record, pipeRoot: root }).map((item) => item.level);
  assert.deepEqual(levels('2026-07-16'), ['error']);
  assert.deepEqual(levels('2026-01-01'), ['warning']);
  assert.deepEqual(levels(null), ['warning']);
  assert.deepEqual(inspectMarkdown(recordWith('2026-07-16'), { path: path.join(root, 'utils', 'rules', 'rule-a.md'), pipeRoot: root }).map((item) => item.level), ['warning']);
  assert.deepEqual(inspectMarkdown(recordWith('2026-07-16'), { path: record, pipeRoot: workspace(null) }).map((item) => item.level), ['warning']);
});

test('findings that the check reported before keep the error level everywhere', () => {
  const root = workspace('2026-01-01');
  const levels = inspectMarkdown('<foo_bar> and <br>', { path: path.join(root, 'utils', 'rules', 'rule-a.md'), pipeRoot: root }).map((item) => item.level);
  assert.deepEqual(levels, ['error', 'error']);
});

function runCli(args, input) {
  return spawnSync(process.execPath, [path.join(__dirname, 'validate-pure-markdown.cjs'), ...args], { input, encoding: 'utf8' });
}

test('the command line prints warning lines and exits non-zero only for errors', () => {
  const root = workspace('2026-01-01');
  const record = path.join(root, 'project', '00-notes', 'note-001-a.md');
  fs.writeFileSync(record, recordWith('2026-01-01'));
  const warned = runCli(['--root', root, record]);
  assert.equal(warned.status, 0);
  assert.match(warned.stderr, /\[warning\] .*note-001-a\.md:5:5 — raw HTML: <mês>; use put the text in inline code/);
  fs.writeFileSync(record, recordWith('2026-07-16'));
  const failed = runCli(['--root', root, record]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /\[error\] /);
  assert.match(failed.stderr, /Summary: error=1 warning=0/);
});

test('--stdin takes the level of a record from --label and is a warning otherwise', () => {
  const root = workspace('2026-01-01');
  const label = '.pipes/project/00-notes/note-001-a.md';
  const asRecord = runCli(['--stdin', '--root', root, '--label', label], recordWith('2026-07-16'));
  assert.equal(asRecord.status, 1);
  const unlabeled = runCli(['--stdin', '--root', root], recordWith('2026-07-16'));
  assert.equal(unlabeled.status, 0);
  assert.match(unlabeled.stderr, /\[warning\] stdin:5:5/);
});
