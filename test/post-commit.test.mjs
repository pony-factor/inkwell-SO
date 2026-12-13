import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  REVIEW_TITLE, applyReviewPatch, changedLines, currentCommit, makeGit,
  editReview, normalizeMarkdownPunctuation, proposedText, reviewMarkdown, reviewPatch
} from '../src/post-commit.mjs';

test('post-commit preferences come from the local Inkwell profile', async () => {
  const { postCommitConfiguration } = await import('../src/post-commit-config.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'inkwell-prefs-'));
  try {
    const directory = path.join(root, 'inkwell-so');
    await mkdir(directory);
    await writeFile(path.join(directory, 'post-commit.json'), JSON.stringify({
      ollamaModel: 'personal:1', dialect: 'en-GB', customWords: ['Instinet']
    }));
    const env = { XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, OLLAMA_MODEL: 'fallback:1' };
    await writeFile(path.join(directory, 'post-commit.patch.json'), JSON.stringify({
      ollamaModel: 'migrated:1', preserveLineBreaks: false, extraInstructions: 'Keep fixture instructions.'
    }));
    const shared = await postCommitConfiguration(undefined, env);
    assert.equal(shared.model, 'migrated:1');
    assert.equal(shared.preferences.preserveLineBreaks, false);
    assert.equal(shared.preferences.extraInstructions, 'Keep fixture instructions.');
    assert.equal(shared.preferences.dialect, 'en-GB');
    assert.deepEqual(shared.preferences.customWords, ['Instinet']);
    const standalone = await postCommitConfiguration(
      (key, fallback) => key === 'ollama.model' ? 'editor:1' : fallback, env
    );
    assert.equal(standalone.model, 'editor:1');
    assert.equal(standalone.preferences.dialect, 'en-GB');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('only local commit reflog actions schedule checks', async () => {
  const head = 'a'.repeat(40);
  const git = action => async command =>
    command === 'reflog' ? `${head}\0${action}\n` : 'refs/heads/main\n';
  assert.deepEqual(await currentCommit(git('commit: Docs')), { head, branch: 'refs/heads/main' });
  assert.deepEqual(await currentCommit(git('commit (initial): Docs')), { head, branch: 'refs/heads/main' });
  for (const action of ['checkout: moving from main to next', 'pull: Fast-forward',
    'commit (amend): Docs', 'reset: moving to HEAD^', 'commit: ' + REVIEW_TITLE]) {
    assert.equal(await currentCommit(git(action)), null);
  }
});

test('checks added lines, preserves Markdown structure and scopes help punctuation', async () => {
  const text = [
    'Unchanged — line.',
    '- `fetch` — Fetchh ledger entries.',
    '- `key` — Example M2..',
    'Prosee — somewhere in pages 10-14.',
    '```sh',
    'This is code — no changes.',
    '```',
    'Link to [docs](https://example.com/a-b).'
  ].join('\r\n');
  const lines = changedLines('@@ -1,0 +2,7 @@\n@@ -10,2 +10,0 @@');
  const result = await reviewMarkdown('FULL_HELP_DOCS.md', text, lines, {},
    async ({ text }) => text.trimStart().replace('Fetchh', 'Fetch').replace('Prosee', 'Prose'));
  assert.deepEqual(result.map(({ index, after, ending }) => [index, after, ending]), [
    [1, '- `fetch` — Fetch ledger entries', '\r\n'],
    [3, 'Prose—somewhere in pages 10–14.', '\r\n']
  ]);
  assert.equal(normalizeMarkdownPunctuation('- `fetch` — Fetch ledger entries.', 'other.md'),
    '- `fetch` — Fetch ledger entries.');
  assert.equal(normalizeMarkdownPunctuation('Run `echo 10-14` on 2026-12-05.', 'other.md'),
    'Run `echo 10-14` on 2026-12-05.');
  const rejected = await reviewMarkdown('docs.md', 'Keep this — safe.', new Set([0]), {},
    async ({ text }) => text.replace('—', '-'));
  assert.deepEqual(rejected.map(({ after }) => after), ['Keep this—safe.']);
});

test('applies shared formatting to changed Markdown without adding standalone emojis', async () => {
  const text = 'Unchanged https://example.com/?utm_source=keep.\r\n' +
    'see [example](https://example.com/path/?shared=1) rn\r\n';
  const result = await reviewMarkdown('notes.md', text, new Set([1]), {},
    async ({ text }) => text.replace(/^see /, 'See ') + '.');
  assert.deepEqual(result.map(({ index, after, ending }) => [index, after, ending]), [
    [1, 'See [example](https://example.com/path) right now.', '\r\n']
  ]);
});

test('applies and reverses reviewed hunks without staging or altering unrelated content', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'inkwell-review-'));
  try {
    const git = makeGit(root);
    await git('init', '-q');
    const file = 'docs é.md';
    const absolute = path.join(root, file);
    const original = 'Firstt\r\nSecondt\r\nThirdd';
    await writeFile(absolute, original);
    const corrections = await reviewMarkdown(file, original, new Set([0, 1, 2]), {}, async ({ text }) =>
      text.replace('Firstt', 'First').replace('Secondt', 'Second').replace('Thirdd', 'Third'));
    const files = [{ file, original, corrections }];
    await applyReviewPatch(root, 'git', reviewPatch(files));
    assert.equal(await readFile(absolute, 'utf8'), proposedText(files[0]));
    assert.equal(await git('ls-files'), '');
    await applyReviewPatch(root, 'git', reviewPatch(files, true));
    assert.equal(await readFile(absolute, 'utf8'), original);
    await writeFile(absolute, original.replace('Secondt', 'Concurrent edit'));
    await assert.rejects(applyReviewPatch(root, 'git', reviewPatch(files)));
    assert.equal(await readFile(absolute, 'utf8'), original.replace('Secondt', 'Concurrent edit'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('soft-wrap corrections preserve CRLF through review and revert', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'inkwell-wrap-'));
  try {
    await makeGit(root)('init', '-q');
    const file = 'notes.md';
    const absolute = path.join(root, file);
    const original = 'For more information see the\r\n[reference](https://example.com).\r\n\r\nLastt line.';
    await writeFile(absolute, original);
    const corrections = await reviewMarkdown(file, original, new Set([0, 1, 3]),
      { preserveLineBreaks: false }, async ({ text }) => text.replace('Lastt', 'Last'));
    const files = [{ file, original, corrections }];
    const expected = 'For more information see the [reference](https://example.com).\r\n\r\nLast line.';
    assert.equal(proposedText(files[0]), expected);
    await applyReviewPatch(root, 'git', reviewPatch(files));
    assert.equal(await readFile(absolute, 'utf8'), expected);
    await applyReviewPatch(root, 'git', reviewPatch(editReview(files, [])));
    assert.equal(await readFile(absolute, 'utf8'), original);
    const protectedBreak = original.replace('see the', 'see the  ');
    assert.equal((await reviewMarkdown(file, protectedBreak, new Set([0, 1]), { preserveLineBreaks: false },
      async ({ text }) => text)).length, 0);
    assert.equal((await reviewMarkdown(file, original, new Set([0, 1]), { preserveLineBreaks: true },
      async ({ text }) => text)).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
