import { stdin, stdout, stderr } from 'node:process';
import { postCommitConfiguration } from './post-commit-config.mjs';
import { reviewMarkdown } from './post-commit.mjs';

const limit = 4 * 1024 * 1024;
try {
  let size = 0;
  const chunks = [];
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > limit) throw new Error('Inkwell request is too large.');
    chunks.push(chunk);
  }
  const { version, file, content, ranges } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (![1, 2].includes(version) || typeof file !== 'string' || !/\.mdx?$/i.test(file) ||
      typeof content !== 'string' || content.includes('\0') || !Array.isArray(ranges)) {
    throw new Error('Invalid Inkwell Markdown request.');
  }
  const count = content.split('\n').length;
  const changed = new Set();
  let previousEnd = 0;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger) ||
        range[0] <= previousEnd || range[1] < range[0] || range[1] > count) {
      throw new Error('Invalid Inkwell changed-line ranges.');
    }
    const [start, end] = range;
    for (let line = start - 1; line < end; line++) changed.add(line);
    previousEnd = end;
  }
  const { model, preferences, complete } = await postCommitConfiguration();
  const corrections = await reviewMarkdown(file, content, changed, {
    ...preferences, preserveLineBreaks: version === 1 || preferences.preserveLineBreaks
  }, complete);
  stdout.write(JSON.stringify({ version, model, corrections }) + '\n');
} catch {
  stderr.write('Inkwell post-commit spellcheck failed. Check the request, local model, and Inkwell preferences.\n');
  process.exitCode = 1;
}
