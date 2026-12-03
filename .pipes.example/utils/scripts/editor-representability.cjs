#!/usr/bin/env node
// Scanner for Markdown constructs that the Pipes Local editor cannot represent (rule-editor-representable-markdown).
// Dependency-free line scanner. Shared by validate-project-records.cjs, validate-pure-markdown.cjs,
// hook-check-record-markdown.cjs, and generate-catalog.cjs. The only write is ensureCutoverDate.
const fs = require('node:fs');
const path = require('node:path');

const AREAS = [
  ['00-notes', 'note-'],
  ['01-intents', 'intent-'],
  ['02-specs', 'spec-'],
  ['03-missions', 'mission-'],
  ['04-plans', 'plan-'],
  ['05-decisions', 'decision-'],
  ['06-outcomes', 'outcome-'],
  ['07-artifacts', 'artifact-'],
];
const STATE_FILE = ['utils', 'state', 'editor-representability.json'];
const RULE_FILE = ['utils', 'rules', 'rule-editor-representable-markdown.md'];
const STARTER_ROOT_NAME = '.pipes.example';

const CONSTRUCTS = {
  'paragraph-after-nested-list': 'a note in the first line of the item before the nested list, or a nested item',
  'ordered-list-start': 'an ordered list that starts at 1; split steps with headings and lists that each start at 1',
  'colon-before-name': 'inline code, or the colon escaped as \\:',
  'pipe-in-table-code': 'the pipe escaped as \\|',
  'hard-line-break': 'two paragraphs or list items (no equivalent form exists; this adds space between the lines)',
  'indented-code-block': 'a fenced code block',
};

function isProjectRecord(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false;
  const parts = filePath.split(/[\\/]/);
  if (parts.length < 3) return false;
  const name = parts[parts.length - 1];
  const area = parts[parts.length - 2];
  const parent = parts[parts.length - 3];
  if (parent !== 'project' || !name.endsWith('.md')) return false;
  return AREAS.some(([dir, prefix]) => dir === area && name.startsWith(prefix));
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function findingLevel(created, cutoverDate) {
  const createdText = typeof created === 'string' ? created.trim().replace(/^['"]|['"]$/g, '') : created;
  if (validDate(createdText) && validDate(cutoverDate) && createdText > cutoverDate) return 'error';
  return 'warning';
}

function statePath(pipeRoot) {
  return path.join(pipeRoot, ...STATE_FILE);
}

function readCutoverDate(pipeRoot) {
  try {
    const value = JSON.parse(fs.readFileSync(statePath(pipeRoot), 'utf8'))?.cutoverDate;
    return validDate(value) ? value : null;
  } catch {
    return null;
  }
}

function localDate(now = new Date()) {
  const pad = (number) => String(number).padStart(2, '0');
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
}

function ensureCutoverDate(pipeRoot, now = new Date()) {
  const root = path.resolve(pipeRoot);
  if (path.basename(root) === STARTER_ROOT_NAME) return { written: false, reason: 'starter' };
  if (!fs.existsSync(path.join(root, ...RULE_FILE))) return { written: false, reason: 'no-rule' };
  const target = statePath(root);
  if (fs.existsSync(target)) return { written: false, reason: 'exists' };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify({ cutoverDate: localDate(now) }, null, 2) + '\n');
  return { written: true, path: target };
}

// Replace every match of the pattern by spaces of the same length.
function blank(text, pattern) {
  return text.replace(pattern, (match) => ' '.repeat(match.length));
}

// Mask inline code spans (a backtick run closes with a run of the same length).
function maskCodeSpans(text) {
  let out = '';
  let index = 0;
  while (index < text.length) {
    if (text[index] !== '`') { out += text[index]; index += 1; continue; }
    let end = index;
    while (text[end] === '`') end += 1;
    const length = end - index;
    let search = end;
    let close = -1;
    while (search < text.length) {
      const next = text.indexOf('`', search);
      if (next === -1) break;
      let runEnd = next;
      while (text[runEnd] === '`') runEnd += 1;
      if (runEnd - next === length) { close = runEnd; break; }
      search = runEnd;
    }
    if (close === -1) { out += text.slice(index, end); index = end; continue; }
    out += ' '.repeat(close - index);
    index = close;
  }
  return out;
}

function maskInline(text) {
  let masked = blank(text, /<!--.*?-->/g);
  masked = maskCodeSpans(masked);
  masked = blank(masked, /<[A-Za-z][A-Za-z0-9+.-]*:[^\s<>]*>/g);
  masked = blank(masked, /\]\([^)\s]*(?:\s+"[^"]*")?\)/g);
  masked = blank(masked, /:selection\[[^\]]*\](?:\{[^}]*\})?/g);
  return masked;
}

function tableRowHasPipeInCode(raw) {
  let index = 0;
  while (index < raw.length) {
    if (raw[index] === '\\') { index += 2; continue; }
    if (raw[index] !== '`') { index += 1; continue; }
    let end = index;
    while (raw[end] === '`') end += 1;
    const length = end - index;
    let search = end;
    let close = -1;
    while (search < raw.length) {
      const next = raw.indexOf('`', search);
      if (next === -1) break;
      let runEnd = next;
      while (raw[runEnd] === '`') runEnd += 1;
      if (runEnd - next === length) { close = next; break; }
      search = runEnd;
    }
    if (close === -1) { index = end; continue; }
    if (/(^|[^\\])\|/.test(raw.slice(end, close))) return true;
    index = close + length;
  }
  return false;
}

function indentOf(line) {
  let width = 0;
  for (const char of line) {
    if (char === ' ') width += 1;
    else if (char === '\t') width += 4 - (width % 4);
    else break;
  }
  return width;
}

const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;
const THEMATIC_BREAK = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE_OPEN = /^\s*(?:`{3,}|~{3,})/;
const MARKER = /^(\s*)([-+*]|\d{1,9}[.)])(?:(\s+)(.*)|$)/;
const HARD_BREAK = /(?:\s{2,}|(?<!\\)\\)$/;

// A list marker that can interrupt a paragraph: a bullet, or an ordered number 1.
function interruptsParagraph(marker) {
  return !/^\d/.test(marker) || /^1[.)]$/.test(marker);
}

// Classify each line as text, fence, comment, or directive, so the rest of the scan can skip opaque lines.
function classify(lines) {
  const kinds = new Array(lines.length).fill('text');
  const texts = lines.slice();
  let fence = null;
  let inComment = false;
  let directiveDepth = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (fence) {
      kinds[index] = 'fence';
      const close = line.match(/^\s*(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      continue;
    }
    if (inComment) {
      kinds[index] = 'comment';
      if (line.includes('-->')) inComment = false;
      continue;
    }
    if (directiveDepth > 0) {
      kinds[index] = 'directive';
      if (/^:{3,}\s*$/.test(line)) directiveDepth -= 1;
      else if (/^:{3,}comments?\b/.test(line)) directiveDepth += 1;
      continue;
    }
    const open = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      kinds[index] = 'fence';
      fence = { char: open[1][0], length: open[1].length };
      continue;
    }
    if (/^:{3,}comments?\b/.test(line)) {
      kinds[index] = 'directive';
      directiveDepth = 1;
      continue;
    }
    let text = blank(line, /<!--.*?-->/g);
    const start = text.indexOf('<!--');
    if (start !== -1) {
      text = text.slice(0, start);
      inComment = true;
      if (!text.trim()) { kinds[index] = 'comment'; continue; }
    } else if (!text.trim() && line.trim()) {
      kinds[index] = 'comment';
      continue;
    }
    texts[index] = text;
  }
  return { kinds, texts };
}

function scan(body) {
  const results = [];
  const lines = String(body).split(/\r?\n/);
  const { kinds, texts } = classify(lines);
  const stack = [];
  let prevBlank = true;
  let prevPara = false;
  let inCode = false;
  let inTable = false;
  const add = (line, construct) => results.push({ line, construct, suggestedForm: CONSTRUCTS[construct] });

  // A paragraph line that ends in a hard break and is followed by a paragraph line.
  const followedByParagraph = (index) => {
    const following = texts[index + 1];
    if (following === undefined || kinds[index + 1] !== 'text' || !following.trim()) return false;
    if (HEADING.test(following) || THEMATIC_BREAK.test(following) || FENCE_OPEN.test(following)) return false;
    const marker = MARKER.exec(following);
    return !(marker && interruptsParagraph(marker[2]));
  };

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const raw = texts[index];
    if (kinds[index] !== 'text') {
      prevBlank = false;
      prevPara = false;
      inCode = false;
      inTable = false;
      continue;
    }
    if (!raw.trim()) {
      prevBlank = true;
      prevPara = false;
      inTable = false;
      continue;
    }
    const line = raw.replace(/^(?:\s{0,3}>\s?)+/, (match) => ' '.repeat(match.length));
    const indent = indentOf(line);
    const afterBlank = prevBlank;
    const wasPara = prevPara;
    const lazy = wasPara && !afterBlank;
    prevBlank = false;

    // Inline constructs do not depend on the block structure.
    const following = texts[index + 1];
    const isTableRow = inTable
      || (raw.includes('|') && following !== undefined && kinds[index + 1] === 'text' && following.includes('|') && DELIMITER_ROW.test(following));
    if (isTableRow) {
      inTable = true;
      if (tableRowHasPipeInCode(raw)) add(lineNumber, 'pipe-in-table-code');
    }
    const colons = maskInline(line).match(/(?<=[^\s:\\]):(?=[A-Za-z])/g) || [];
    colons.forEach(() => add(lineNumber, 'colon-before-name'));

    // An indented code block starts four columns past the content indent of its container.
    if (!lazy) {
      const enclosing = stack.filter((item) => item.content <= indent);
      const base = enclosing.length ? enclosing[enclosing.length - 1].content : 0;
      if (indent - base >= 4) {
        while (stack.length && stack[stack.length - 1].content > indent) stack.pop();
        if (!inCode) add(lineNumber, 'indented-code-block');
        inCode = true;
        prevPara = false;
        continue;
      }
    }
    inCode = false;

    if (HEADING.test(line) || THEMATIC_BREAK.test(line)) {
      while (stack.length && stack[stack.length - 1].content > indent) stack.pop();
      prevPara = false;
      inTable = false;
      continue;
    }

    const marker = MARKER.exec(line);
    const startsList = marker && !(lazy && !interruptsParagraph(marker[2]));
    if (startsList) {
      const markerIndent = indentOf(marker[1]);
      const ordered = /^\d/.test(marker[2]);
      const gap = marker[3] === undefined ? 1 : (marker[3].length >= 5 ? 1 : marker[3].length);
      let sibling = null;
      while (stack.length && stack[stack.length - 1].content > markerIndent) sibling = stack.pop();
      const type = ordered ? marker[2].slice(-1) : marker[2];
      const continuesList = Boolean(sibling) && sibling.type === type && sibling.ordered === ordered;
      if (ordered && !continuesList && Number.parseInt(marker[2], 10) !== 1) add(lineNumber, 'ordered-list-start');
      const parent = stack[stack.length - 1];
      if (parent) parent.lastChild = 'list';
      stack.push({ content: markerIndent + marker[2].length + gap, type, ordered, lastChild: 'para' });
      prevPara = Boolean(marker[4] && marker[4].trim());
      if (prevPara && HARD_BREAK.test(raw) && followedByParagraph(index)) add(lineNumber, 'hard-line-break');
      continue;
    }

    // A line that is not a list item.
    if (!lazy) {
      while (stack.length && stack[stack.length - 1].content > indent) stack.pop();
      const owner = stack[stack.length - 1];
      if (owner) {
        if (afterBlank && owner.lastChild === 'list') add(lineNumber, 'paragraph-after-nested-list');
        owner.lastChild = 'para';
      }
    }
    prevPara = !isTableRow;
    if (prevPara && HARD_BREAK.test(raw) && followedByParagraph(index)) add(lineNumber, 'hard-line-break');
  }
  return results.sort((left, right) => left.line - right.line);
}

module.exports = {
  AREAS,
  CONSTRUCTS,
  ensureCutoverDate,
  findingLevel,
  isProjectRecord,
  readCutoverDate,
  scan,
  validDate,
};
