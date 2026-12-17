import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { collectAdvisory } from '../src/post-commit-advisory.mjs';
import { makeGit } from '../src/post-commit.mjs';
import { makeOllamaComplete } from '../src/ollama.mjs';
import view from '../vscode/post-commit.cjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'inkwell-advisory-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = makeGit(root);
  await git('init', '-b', 'main');
  await git('config', 'user.name', 'Synthetic Test');
  await git('config', 'user.email', 'fixture@example.test');
  const file = path.join(root, 'notes.md');
  await writeFile(file, 'Unchanged baseline words.\n');
  await git('add', 'notes.md');
  await git('commit', '-m', 'Seed synthetic fixture');
  await writeFile(file, 'Unchanged baseline words.\nTeh committed sentence.\n');
  await git('add', 'notes.md');
  await git('commit', '-m', 'Commit synthetic review text');
  return { root, git, file, head: (await git('rev-parse', 'HEAD')).trim() };
}

function settings(git, ownership = false) {
  return async (...args) => args[0] === 'config' && args[1] === '--global'
    ? String(ownership) : git(...args);
}
const token = () => new AbortController().signal;
const feedback = async ({ text }) => text.replace('Teh', 'The');

test('real Git commit prompts with exact committed text and shows one read-only review across owners', async (t) => {
  const { file, git, head } = await fixture(t);
  await writeFile(file, 'Working tree only. Never send this.\n');
  let calls = 0;
  const options = {
    git: settings(git), expectedHead: head, enabled: () => true, signal: token(),
    configure: async () => ({
      preferences: {},
      complete: async (input) => {
        calls++;
        assert.match(input.text, /Teh committed sentence/);
        assert.doesNotMatch(input.text, /Working tree only|Unchanged baseline/);
        return feedback(input);
      },
    }),
  };
  const [a,b] = await Promise.all([collectAdvisory(options), collectAdvisory(options)]);
  assert.equal(calls, 1);
  assert.equal(Number(Boolean(a)) + Number(Boolean(b)), 1);
  const report = a ?? b;
  assert.equal(report.commit.head, head);
  assert.equal(report.files[0].corrections[0].after, 'The committed sentence.');
  const html = view.reviewHtml(report.files, head);
  assert.match(html, /The committed sentence/);
  assert.doesNotMatch(html, /<button|<script/);
  assert.equal(await readFile(file, 'utf8'), 'Working tree only. Never send this.\n');
  assert.equal(await options.git('diff', '--cached', '--name-only'), '');
  assert.equal((await git('rev-parse', 'HEAD')).trim(), head);
  assert.equal(await collectAdvisory(options), null);
});

test('disabled and Sweetiebot-owned commits never call the model', async (t) => {
  const { git, head } = await fixture(t);
  for (const [owned, enabled] of [[true, true], [false, false]]) {
    assert.equal(await collectAdvisory({
      git: settings(git, owned), expectedHead: head, enabled: () => enabled, signal: token(),
      configure: () => assert.fail('must not configure completion'),
    }), null);
  }
});

test('drops a result after a later commit, and after cancellation', async (t) => {
  for (const cancel of [false, true]) {
    const { file, git, head } = await fixture(t);
    const controller = new AbortController();
    let started;
    const began = new Promise((resolve) => { started = resolve; });
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    const result = collectAdvisory({
      git: settings(git), expectedHead: head, enabled: () => true, signal: controller.signal,
      configure: async () => ({preferences: {}, complete: async (input) => {
        started();
        await wait;
        return feedback(input);
      }}),
    });
    await began;
    if (cancel) controller.abort();
    else {
      await writeFile(file, 'A newer real commit.\n');
      await git('add', 'notes.md');
      await git('commit', '-m', 'Replace synthetic text');
    }
    release();
    assert.equal(await result, null);
  }
});

test('the Ollama adapter refuses redirects and forwards cancellation', async () => {
  const controller = new AbortController();
  const complete = makeOllamaComplete({
    signal: controller.signal,
    fetchImpl: async (url, { signal, redirect }) => {
      assert.match(String(url), /^http:\/\/127\.0\.0\.1:/);
      assert.equal(redirect, 'error');
      controller.abort();
      assert.equal(signal.aborted, true);
      signal.throwIfAborted();
    },
    env: { OLLAMA_URL: 'http://127.0.0.1:11434' },
  });
  await assert.rejects(complete({ instructions: 'Check fixture', text: 'Synthetic text' }), { name: 'AbortError' });
});

test('VS Code Git status event opens feedback after an actual commit', async (t) => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { root, git, file, head } = await fixture(t);
  const configPath = path.join(root, 'empty-global-config');
  await writeFile(configPath, '');
  const oldGlobal = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = configPath;
  t.after(() => {
    if (oldGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = oldGlobal;
  });

  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const text = JSON.parse(raw).messages.at(-1).content;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ message: { content: text.replace('Teh', 'The') } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  let event;
  const disposable = { dispose() {} };
  const repo = {
    rootUri: { scheme: 'file', fsPath: root },
    state: { HEAD: { name: 'main', commit: head }, onDidChange(fn) { event = fn; return disposable; } },
  };
  const gitApi = {
    git: { path: 'git' }, repositories: [repo], onDidOpenRepository: () => disposable,
    onDidCloseRepository: () => disposable,
  };
  const context = { subscriptions: [] };
  t.after(() => context.subscriptions.forEach((entry) => entry.dispose()));
  let rendered;
  const opened = new Promise((resolve) => { rendered = resolve; });
  const vscode = {
    extensions: { getExtension: () => ({ activate: async () => ({ enabled: true, getAPI: () => gitApi }) }) },
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({
        get: () => true,
        inspect: (key) => key === 'ollama.url' ? { workspaceValue: url } : undefined,
      }),
      onDidChangeConfiguration: () => disposable,
    },
    commands: { registerCommand: () => disposable },
    ViewColumn: { Active: 1 },
    window: {
      createWebviewPanel(...args) {
        assert.equal(args.at(-1).enableScripts, false);
        return { webview: { set html(value) { rendered(value); } }, onDidDispose() {}, dispose() {} };
      },
      showInformationMessage: (message) => rendered(message),
    },
  };
  await view.registerPostCommit(vscode, context);
  event();
  await writeFile(file, 'Unchanged baseline words.\nTeh next committed sentence.\n');
  await git('add', 'notes.md');
  await git('commit', '-m', 'Run post-commit fixture');
  repo.state.HEAD.commit = (await git('rev-parse', 'HEAD')).trim();
  event();
  const deadline = AbortSignal.timeout(5000);
  const html = await Promise.race([
    opened, new Promise((_, reject) => deadline.addEventListener('abort', () => reject(Error('No feedback opened')))),
  ]);
  assert.match(html, /The next committed sentence/);
  assert.equal(await readFile(file, 'utf8'), 'Unchanged baseline words.\nTeh next committed sentence.\n');
  assert.equal(await git('status', '--porcelain', '--untracked-files=no'), '');
});

test('Sweetiebot background commits review only the finalized SHA', async (t) => {
  const { root, git, file, head } = await fixture(t);
  const { execFileSync } = await import('node:child_process');
  const run = (args) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, GIT_REFLOG_ACTION: 'sweetiebot-background:123456789AB' },
  }).trim();
  await writeFile(file, 'Unchanged baseline words.\nTeh finalized sentence.\n');
  await git('add', 'notes.md');
  run(['commit', '-m', 'hoof_123456789AB']);
  const pending = (await git('rev-parse', 'HEAD')).trim();
  const options = {
    git: settings(git), enabled: () => true, signal: token(),
    configure: async () => ({ preferences: {}, complete: feedback }),
  };
  assert.match(await git('reflog', '-1', '--format=%gs'), /sweetiebot-background:123456789AB:/);
  assert.equal(await collectAdvisory({ ...options, expectedHead: pending }), null);
  const tree = (await git('rev-parse', 'HEAD^{tree}')).trim();
  const final = (await git('commit-tree', tree, '-p', head, '-m', 'Finalize demo message')).trim();
  await git('update-ref', '-m', 'sweetiebot: finalize queued commit messages', 'refs/heads/main', final, pending);
  const result = await collectAdvisory({ ...options, expectedHead: final });
  assert.equal(result.commit.head, final);
  assert.equal(result.files[0].corrections[0].after, 'The finalized sentence.');
  assert.equal(await collectAdvisory({ ...options, expectedHead: final }), null);
});
