import { execFile, spawn } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { MAX_INPUT_LENGTH, maskProtectedText, spellcheckText } from './core.mjs';

export const REVIEW_TITLE = '📝 Spellcheck Markdown prose';
const exec = promisify(execFile);
const gitOptions = { maxBuffer: 16 * 1024 * 1024, timeout: 30_000, windowsHide: true };
const markdownPath = /\.(?:md|mdx)$/i;
const helpEntry = /^(\s*[-*] +`[^`]+` +— +)(\S.*)$/;
const protectedPunctuation = text => text.match(/[^\p{L}\p{M}\s]/gu)?.join('') || '';
const wordCount = text => text.match(/[\p{L}\p{N}]+/gu)?.length || 0;
const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

export function makeGit(root, executable = 'git') {
  return async (...args) => (await exec(executable, ['--literal-pathspecs', ...args], {
    ...gitOptions, cwd: root
  })).stdout;
}

export async function currentCommit(git) {
  // A reflog action distinguishes a real commit from checkout, reset, pull or rebase.
  const entry = (await git('reflog', '-1', '--format=%H%x00%gs', 'HEAD')).trimEnd();
  const [head, action] = entry.split('\0');
  if (!/^[a-f0-9]{40,64}$/.test(head) || !/^commit(?: \(initial\))?: /.test(action || '')) return null;
  const branch = (await git('symbolic-ref', '--quiet', 'HEAD').catch(() => '')).trim();
  if (!branch) return null;
  const subject = action.slice(action.indexOf(': ') + 2);
  if (subject === REVIEW_TITLE) return null;
  return { head, branch };
}

export function changedLines(diff) {
  const lines = new Set();
  for (const line of diff.split('\n')) {
    const match = hunk.exec(line);
    if (!match) continue;
    const start = Number(match[1]);
    const count = Number(match[2] ?? 1);
    for (let index = start - 1; index < start + count - 1; index++) lines.add(index);
  }
  return lines;
}

function splitLines(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

function splitEnding(line) {
  const ending = /\r?\n$/.exec(line)?.[0] || '';
  return [ending ? line.slice(0, -ending.length) : line, ending];
}

function isStructural(body) {
  return !body.trim() || /^\s*(?:<|\||\[[^\]]+\]:|(?:[-*_]\s*){3,}$)/.test(body) ||
    /^(?: {4}|\t)/.test(body);
}

export function normalizeMarkdownPunctuation(line, file, preferences) {
  const entry = helpEntry.exec(line);
  const { masked, restore } = maskProtectedText(entry ? entry[2] : line, preferences);
  let updated = masked
    .replace(/(?<=\S)[ \t]*—[ \t]*(?=\S)/gu, '—')
    .replace(/(?<![\w./-])(\d+(?:\.\d+)?)[ \t]*-[ \t]*(\d+(?:\.\d+)?)(?![\w/-]|\.[\w])/gu, '$1–$2');
  if (entry && path.basename(file) === 'FULL_HELP_DOCS.md') {
    updated = updated.replace(/(?<!\.)\.(?=[ \t]*$)/, '');
  }
  const prose = restore(updated);
  return entry ? entry[1] + prose : prose;
}

function preservesProse(before, after) {
  return !after.includes('\r') &&
    /^\s*/.exec(before)[0] === /^\s*/.exec(after)[0] &&
    /[ \t]*$/.exec(before)[0] === /[ \t]*$/.exec(after)[0] &&
    wordCount(before) === wordCount(after) &&
    protectedPunctuation(before) === protectedPunctuation(after) &&
    JSON.stringify(before.match(/\d+(?:\.\d+)?/g)) === JSON.stringify(after.match(/\d+(?:\.\d+)?/g));
}

function canJoinSoftBreak(first, second, nextLine) {
  const plain = line => !/^(?:\s|[#>+*|<]|[-=]{2,}\s*$|[-+]\s|\d+[.)]\s|\[[^\]]+\]:)/u.test(line) &&
    !line.includes('|') && !/[ \t\\]$/.test(line);
  return plain(first) && plain(second) && !/^\s*(?:=+|-+)\s*$/.test(nextLine || '') &&
    !/[.!?:;]$/.test(first) && (first.length >= 65 && /^\p{Ll}/u.test(second) ||
      /^\[[^\]]+\]\([^)]+\)[.!?,]?$/.test(second));
}

export async function reviewMarkdown(file, content, changed, preferences, complete) {
  const lines = splitLines(content);
  const candidates = [];
  let fence;
  let frontMatter = /^---\s*$/.test(splitEnding(lines[0] || '')[0]);
  let comment = false;
  for (const [index, line] of lines.entries()) {
    const [body, ending] = splitEnding(line);
    if (frontMatter) {
      if (index > 0 && /^(?:---|\.\.\.)\s*$/.test(body)) frontMatter = false;
      continue;
    }
    if (comment || body.includes('<!--')) {
      comment = !body.includes('-->');
      continue;
    }
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(body);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length &&
          !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    if (!changed.has(index) || isStructural(body) || body.length > MAX_INPUT_LENGTH) continue;

    // The generated list prefix and separator are layout. Check only the description.
    const entry = helpEntry.exec(body);
    candidates.push({ index, body, ending, entry, prose: entry ? entry[2] : body });
  }

  const suggestions = new Map();
  for (let start = 0; start < candidates.length;) {
    let end = start + 1;
    let size = candidates[start].prose.length;
    while (end < candidates.length && candidates[end].index === candidates[end - 1].index + 1 &&
      size + candidates[end].prose.length + 1 <= 4000) {
      size += candidates[end++].prose.length + 1;
    }
    const batch = candidates.slice(start, end);
    start = end;
    const checked = await spellcheckText(batch.map(({ prose }) => prose).join('\n'), preferences, complete);
    const revised = (checked.rejected ? checked.original : checked.corrected).split('\n');
    for (const [offset, { index, entry, prose }] of batch.entries()) {
      const suggestion = revised[offset];
      const spelling = preservesProse(prose, suggestion) ? suggestion : prose;
      const corrected = normalizeMarkdownPunctuation(entry ? entry[1] + spelling : spelling, file, preferences);
      suggestions.set(index, corrected);
    }
  }
  const corrections = [];
  for (let offset = 0; offset < candidates.length; offset++) {
    const { index, body, ending } = candidates[offset];
    const after = suggestions.get(index);
    const next = candidates[offset + 1];
    if (preferences?.preserveLineBreaks === false && next?.index === index + 1 &&
        canJoinSoftBreak(body, next.body, lines[next.index + 1])) {
      corrections.push({ index, before: body + ending + next.body,
        after: after + ' ' + suggestions.get(next.index), ending: next.ending });
      offset++;
    } else if (after !== body) {
      corrections.push({ index, before: body, after, ending });
    }
  }
  return corrections;
}

export async function collectReview(root, git, commit, preferences, complete, isDirty = () => false) {
  const names = await git('diff-tree', '--root', '-r', '--no-renames', '--no-commit-id',
    '--name-only', '--diff-filter=AM', '-z', commit.head);
  const files = [];
  for (const file of names.split('\0').filter(name => markdownPath.test(name))) {
    const absolute = path.join(root, file);
    const original = await readMarkdown(root, absolute);
    if (original === null || isDirty(absolute) || await hasChanges(git, file)) continue;
    const diff = await git('show', '--format=', '--unified=0', '--no-ext-diff', '--no-textconv',
      '--no-color', commit.head, '--', file);
    const corrections = await reviewMarkdown(file, original, changedLines(diff), preferences, complete);
    if (corrections.length) files.push({ file, absolute, original, corrections });
  }
  return files;
}

export async function readMarkdown(root, absolute) {
  try {
    const info = await lstat(absolute);
    if (!info.isFile() || info.size > 2 * 1024 * 1024 ||
        path.relative(await realpath(root), await realpath(absolute)).startsWith('..' + path.sep)) return null;
    const bytes = await readFile(absolute);
    const text = bytes.toString('utf8');
    return !text.includes('\0') && bytes.equals(Buffer.from(text)) ? text : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function hasChanges(git, file) {
  return Boolean(await git('diff', '--name-only', '--no-ext-diff', 'HEAD', '--', file) ||
    await git('diff', '--cached', '--name-only', '--no-ext-diff', '--', file));
}

function patchName(prefix, file) {
  const bytes = Buffer.from(prefix + file);
  return '"' + Array.from(bytes, byte => byte >= 32 && byte <= 126 && byte !== 34 && byte !== 92
    ? String.fromCharCode(byte) : '\\' + byte.toString(8).padStart(3, '0')).join('') + '"';
}

function patchLine(prefix, body, ending) {
  return prefix + body + (ending || '\n\\ No newline at end of file\n');
}

export function reviewPatch(files, reverse = false) {
  return files.map(({ file, corrections }) => {
    const from = patchName('a/', file);
    const to = patchName('b/', file);
    let offset = 0;
    const changes = corrections.map(({ index, before, after, ending }) => {
      const oldLines = splitLines(before + ending);
      const newLines = splitLines(after + ending);
      // An empty last line without a terminator is still a one-line replacement.
      if (!oldLines.length) oldLines.push('');
      if (!newLines.length) newLines.push('');
      const oldRange = `${index + 1},${oldLines.length}`;
      const newRange = `${index + offset + 1},${newLines.length}`;
      offset += newLines.length - oldLines.length;
      const hunk = (lines, prefix) => lines.map(line => patchLine(prefix, ...splitEnding(line))).join('');
      return reverse
        ? `@@ -${newRange} +${oldRange} @@\n` + hunk(newLines, '-') + hunk(oldLines, '+')
        : `@@ -${oldRange} +${newRange} @@\n` + hunk(oldLines, '-') + hunk(newLines, '+');
    });
    return changes.length ? `diff --git ${from} ${to}\n--- ${from}\n+++ ${to}\n` + changes.join('') : '';
  }).join('');
}

export function proposedText({ original, corrections }) {
  const lines = splitLines(original);
  for (const { index, before, after, ending } of corrections.slice().reverse()) {
    lines.splice(index, before.split('\n').length, after + ending);
  }
  return lines.join('');
}

export function editReview(files, chosen) {
  return files.map((file, fileIndex) => {
    let offset = 0;
    const corrections = [];
    const choices = new Map(chosen[fileIndex]?.corrections.map(edit => [edit.index, edit.after]));
    for (const { index, before, after, ending } of file.corrections) {
      const selected = choices.get(index) ?? before;
      if (selected !== after) corrections.push({ index: index + offset, before: after, after: selected, ending });
      offset += after.split('\n').length - before.split('\n').length;
    }
    return { ...file, corrections };
  });
}

export async function applyReviewPatch(root, executable, patch) {
  if (!patch) return;
  await new Promise((resolve, reject) => {
    const child = spawn(executable, ['apply', '--unidiff-zero', '--whitespace=nowarn', '-'], {
      cwd: root, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe']
    });
    let error = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(error.trim() || 'Git could not apply the reviewed changes.')));
    child.stdin.on('error', () => { /* The Git exit status reports a closed pipe. */ });
    child.stdin.end(patch);
  });
}
