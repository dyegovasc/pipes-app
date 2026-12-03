const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { decide, hookOutput } = require('./hook-check-record-markdown.cjs');

const CWD = '/ws';
const RECORD = '/ws/.pipes/project/04-plans/plan-001-a.md';
const frontmatter = (created = '2026-07-16') => ['---', 'title: A', 'created: ' + created, '---'].join('\n');
const record = (body, created) => frontmatter(created) + '\n' + body + '\n';
const reader = (text) => () => text;

// Fields that Claude Code gave on 2026-12-03 (plan-095 step 2). The hook reads only these.
const writeCreate = (text) => ({ tool_name: 'Write', cwd: CWD, tool_input: { file_path: RECORD, content: text }, tool_response: { type: 'create', filePath: RECORD, content: text, structuredPatch: [], originalFile: null, userModified: false } });
const writeUpdate = (text, original) => ({ tool_name: 'Write', cwd: CWD, tool_input: { file_path: RECORD, content: text }, tool_response: { type: 'update', filePath: RECORD, content: text, structuredPatch: [], originalFile: original, userModified: false } });
const editOf = (newString, original) => ({ tool_name: 'Edit', cwd: CWD, tool_input: { file_path: RECORD, old_string: 'x', new_string: newString, replace_all: false }, tool_response: { filePath: RECORD, oldString: 'x', newString, originalFile: original, structuredPatch: [], userModified: false, replaceAll: false } });

const INCIDENT = '1. Prepare the release\n\n   - Check the notes\n   - Check the version\n\n   Remember the tag before you continue.';

test('the exact JSON shape for a new file with a construct', () => {
  const text = record('Call /api/:id now.');
  const result = decide(writeCreate(text), reader(text));
  const parsed = JSON.parse(hookOutput(result));
  assert.deepEqual(Object.keys(parsed), ['hookSpecificOutput']);
  assert.deepEqual(Object.keys(parsed.hookSpecificOutput), ['hookEventName', 'additionalContext']);
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(parsed.hookSpecificOutput.additionalContext, /\.pipes\/project\/04-plans\/plan-001-a\.md line 5 \[warning\]: colon-before-name; use /);
});

test('a new file has no text before the write, so every finding is kept', () => {
  const text = record('Call /api/:id now.\n\nSee catalogue:pin too.');
  const context = JSON.parse(hookOutput(decide(writeCreate(text), reader(text)))).hookSpecificOutput.additionalContext;
  assert.match(context, /line 5 /);
  assert.match(context, /line 7 /);
});

test('an Edit that adds nested bullets above an old paragraph reports the old paragraph line', () => {
  const before = record('1. Prepare the release\n\n   Old paragraph in the item.');
  const after = record('1. Prepare the release\n\n   - Check the notes\n   - Check the version\n\n   Old paragraph in the item.');
  const result = decide(editOf('   - Check the notes\n   - Check the version', before), reader(after));
  assert.match(result.context, /paragraph-after-nested-list/);
  assert.match(result.context, /line 10 /);
});

test('an Edit that writes the incident shape reports the line of the note', () => {
  const before = record('1. Prepare the release');
  const after = record(INCIDENT);
  assert.match(decide(editOf(INCIDENT, before), reader(after)).context, /line 10 /);
});

test('a Write over an old record keeps only the findings that the old text lacks', () => {
  const old = record('Call /api/:id now.');
  const after = record('Call /api/:id now.\n\nThe key catalogue:pin is used.');
  const result = decide(writeUpdate(after, old), reader(after));
  assert.equal((result.context.match(/colon-before-name/g) || []).length, 1);
  assert.match(result.context, /line 7 /);
  assert.equal(decide(writeUpdate(old, old), reader(old)).decision, 'none');
});

test('a copied line with an old construct is still reported', () => {
  const old = record('Call /api/:id now.');
  const after = record('Call /api/:id now.\n\nCall /api/:id now.');
  const result = decide(writeUpdate(after, old), reader(after));
  assert.equal((result.context.match(/colon-before-name/g) || []).length, 1);
  assert.match(result.context, /line 7 /);
});

test('an empty new_string reports nothing', () => {
  const old = record('Call /api/:id now.');
  assert.equal(decide(editOf('', old), reader(old)).decision, 'none');
});

test('a path outside the eight areas, config.md, and other tools report nothing', () => {
  const text = record('Call /api/:id now.');
  const other = (file) => ({ ...writeCreate(text), tool_input: { file_path: file, content: text } });
  assert.equal(decide(other('/ws/README.md'), reader(text)).decision, 'none');
  assert.equal(decide(other('/ws/.pipes/project/04-plans/config.md'), reader(text)).decision, 'none');
  assert.equal(decide(other('/ws/.pipes/utils/rules/rule-a.md'), reader(text)).decision, 'none');
  assert.equal(decide({ tool_name: 'Read', cwd: CWD, tool_input: { file_path: RECORD } }, reader(text)).decision, 'none');
  assert.equal(decide({ tool_name: 'Write', cwd: CWD, tool_input: {} }, reader(text)).decision, 'none');
  assert.equal(decide(null).decision, 'none');
  assert.equal(hookOutput({ decision: 'none' }), '');
});

test('a clean write prints nothing', () => {
  const text = record('Plain text.');
  assert.equal(hookOutput(decide(writeCreate(text), reader(text))), '');
});

test('a raw tag name that is not ASCII is reported with the level of the record', () => {
  const text = record('Use <mês> here.');
  assert.match(decide(writeCreate(text), reader(text)).context, /line 5 \[warning\]: raw-html <mês>; use put the text in inline code/);
});

test('the fallback applies when tool_response gives no text before the write and no new-file marker', () => {
  const after = record('The key catalogue:pin is used here.\n\nOld line with /api/:id inside.');
  const input = { tool_name: 'Edit', cwd: CWD, tool_input: { file_path: RECORD, old_string: 'x', new_string: 'The key catalogue:pin is used here.' }, tool_response: {} };
  const result = decide(input, reader(after));
  assert.match(result.context, /line 5 /);
  assert.doesNotMatch(result.context, /line 7 /);
  assert.equal(decide({ ...input, tool_input: { ...input.tool_input, new_string: '' } }, reader(after)).decision, 'none');
  assert.equal(decide({ ...input, tool_input: { ...input.tool_input, new_string: 'short :a' } }, reader(after)).decision, 'none');
});

test('level is an error for a record created after the cutover date', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-record-'));
  const file = path.join(base, '.pipes', 'project', '04-plans', 'plan-001-a.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(path.join(base, '.pipes', 'utils', 'state'), { recursive: true });
  fs.writeFileSync(path.join(base, '.pipes', 'utils', 'state', 'editor-representability.json'), JSON.stringify({ cutoverDate: '2026-01-01' }));
  const text = record('Call /api/:id now.', '2026-07-16');
  fs.writeFileSync(file, text);
  const input = { tool_name: 'Write', cwd: base, tool_input: { file_path: file, content: text }, tool_response: { type: 'create', originalFile: null } };
  assert.match(decide(input).context, /\[error\]/);
});

test('the command line prints the JSON for a finding, exits 0, never writes, and stays fast', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-cli-'));
  const file = path.join(base, '.pipes', 'project', '04-plans', 'plan-001-a.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = record('Call /api/:id now.');
  fs.writeFileSync(file, text);
  const input = JSON.stringify({ tool_name: 'Write', cwd: base, tool_input: { file_path: file, content: text }, tool_response: { type: 'create', originalFile: null } });
  const started = process.hrtime.bigint();
  const run = spawnSync(process.execPath, [path.join(__dirname, 'hook-check-record-markdown.cjs')], { input, encoding: 'utf8' });
  const milliseconds = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(run.status, 0);
  assert.equal(JSON.parse(run.stdout).hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.ok(milliseconds < 500, 'took ' + milliseconds + ' ms');
  const bad = spawnSync(process.execPath, [path.join(__dirname, 'hook-check-record-markdown.cjs')], { input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, '');
});
