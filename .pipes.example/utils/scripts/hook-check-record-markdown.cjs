#!/usr/bin/env node
// PostToolUse hook for Edit, Write, and MultiEdit (rule-editor-representable-markdown).
// After a write to a project record it runs the editor-representability scan and the raw HTML check on the text
// before and after the write, and returns the new findings to the agent as additionalContext.
// Read-only: it never blocks, never writes a file, and always exits 0.
const fs = require('node:fs');
const path = require('node:path');
const representability = require('./editor-representability.cjs');
const pureMarkdown = require('./validate-pure-markdown.cjs');

const TOOLS = ['Edit', 'Write', 'MultiEdit'];
const MIN_LINE_LENGTH = 8;

function splitFrontmatter(text) {
  const match = String(text).match(/^---\r?\n[\s\S]*?\r?\n---/);
  if (!match) return { body: String(text), offset: 0 };
  return { body: String(text).slice(match[0].length), offset: match[0].split('\n').length - 1 };
}

// Every finding of both checks for one text, with its key (construct and line text).
function findingsOf(text) {
  const lines = String(text).split(/\r?\n/);
  const { body, offset } = splitFrontmatter(text);
  const found = representability.scan(body).map((item) => ({
    line: item.line + offset,
    construct: item.construct,
    suggestedForm: item.suggestedForm,
    projectLevel: true,
  }));
  for (const item of pureMarkdown.findRawHtml(text)) {
    found.push({
      line: item.line,
      construct: 'raw-html ' + item.markup,
      suggestedForm: item.suggestedForm,
      projectLevel: item.newMatch,
    });
  }
  return found
    .map((item) => ({ ...item, key: item.construct + '\u0000' + (lines[item.line - 1] ?? '') }))
    .sort((left, right) => left.line - right.line);
}

function inputLines(toolInput) {
  const parts = [];
  if (typeof toolInput.content === 'string') parts.push(toolInput.content);
  if (typeof toolInput.new_string === 'string') parts.push(toolInput.new_string);
  if (Array.isArray(toolInput.edits)) for (const edit of toolInput.edits) if (typeof edit?.new_string === 'string') parts.push(edit.new_string);
  return new Set(parts.join('\n').split(/\r?\n/).filter((line) => line.length >= MIN_LINE_LENGTH));
}

// The findings of the text after the write that the text before the write does not have.
function newFindings(after, before, fallbackLines) {
  const afterFindings = findingsOf(after);
  if (before === null) {
    const lines = String(after).split(/\r?\n/);
    return afterFindings.filter((item) => fallbackLines.has(lines[item.line - 1] ?? ''));
  }
  const counts = new Map();
  for (const item of findingsOf(before)) counts.set(item.key, (counts.get(item.key) || 0) + 1);
  return afterFindings.filter((item) => {
    const left = counts.get(item.key) || 0;
    if (left > 0) { counts.set(item.key, left - 1); return false; }
    return true;
  });
}

function decide(input, readFile = (file) => fs.readFileSync(file, 'utf8')) {
  try {
    if (!input || !TOOLS.includes(input.tool_name)) return { decision: 'none' };
    const toolInput = input.tool_input || {};
    const target = toolInput.file_path;
    if (!target) return { decision: 'none' };
    const resolved = path.resolve(input.cwd || process.cwd(), target);
    if (!representability.isProjectRecord(resolved)) return { decision: 'none' };

    let after;
    try { after = readFile(resolved); }
    catch { after = typeof toolInput.content === 'string' ? toolInput.content : null; }
    if (typeof after !== 'string') return { decision: 'none' };

    // Claude Code gives the text before the write as originalFile (null for a new file, type "create").
    const response = input.tool_response || {};
    let before = null;
    if (typeof response.originalFile === 'string') before = response.originalFile;
    else if (response.originalFile === null || response.type === 'create') before = '';
    const kept = newFindings(after, before, before === null ? inputLines(toolInput) : new Set());
    if (!kept.length) return { decision: 'none' };

    const pipeRoot = path.resolve(path.dirname(resolved), '..', '..');
    const cutoverDate = representability.readCutoverDate(pipeRoot);
    const frontmatter = String(after).match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || '';
    const createdLevel = representability.findingLevel(frontmatter.match(/^created:\s*(\S+)\s*$/m)?.[1], cutoverDate);
    const label = path.relative(input.cwd || process.cwd(), resolved) || resolved;
    const lines = kept.map((item) => {
      const level = item.projectLevel ? createdLevel : 'error';
      return '- ' + label + ' line ' + item.line + ' [' + level + ']: ' + item.construct + '; use ' + item.suggestedForm;
    });
    return {
      decision: 'context',
      context: 'rule-editor-representable-markdown: the Pipes Local editor cannot represent the text that this write added to a project record. '
        + 'Correct each finding in the text you wrote, then check the record again before you report the write complete.\n' + lines.join('\n'),
    };
  } catch {
    return { decision: 'none' };
  }
}

function hookOutput(result) {
  if (result.decision !== 'context') return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: result.context } });
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    let input;
    try { input = JSON.parse(raw || '{}'); }
    catch { input = null; }
    process.stdout.write(hookOutput(decide(input)));
  });
}

if (require.main === module) main();

module.exports = { decide, hookOutput, findingsOf, newFindings };
