function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function reviewHtml(files, head) {
  const groups = files.map(({ file, corrections }) => `<section><h2>${escapeHtml(file)}</h2>
    ${corrections.map(({ index, before, after }) => `<h3>Line ${index + 1}</h3>
      <p>Committed text</p><pre>${escapeHtml(before)}</pre>
      <p>Suggested text</p><pre>${escapeHtml(after)}</pre>`).join('')}</section>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'">
    <title>Post-commit spellcheck feedback</title></head><body>
    <h1>Post-commit spellcheck feedback</h1>
    <p>Commit <code>${escapeHtml(head)}</code>. These are suggestions only; no files were changed.</p>
    ${groups}</body></html>`;
}

async function registerPostCommit(vscode, context) {
  const extension = vscode.extensions.getExtension('vscode.git');
  if (!extension) return;
  const exports = await extension.activate();
  if (!exports.enabled) return;
  const gitApi = exports.getAPI(1);
  const { makeGit } = await import('../src/post-commit.mjs');
  const { collectAdvisory, stillCurrent, sweetiebotOwnsPostCommit } = await import('../src/post-commit-advisory.mjs');
  const { postCommitConfiguration } = await import('../src/post-commit-config.mjs');
  const repositories = new Map();

  function clear(state) {
    state.controller?.abort();
    state.result = undefined;
    state.panel?.dispose();
    state.panel = undefined;
  }

  function show(state) {
    if (state.panel) {
      state.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'inkwell.postCommitReview', 'Spellcheck Feedback', vscode.ViewColumn.Active,
      { enableScripts: false, localResourceRoots: [] }
    );
    panel.webview.html = reviewHtml(state.result.files, state.result.commit.head);
    state.panel = panel;
    panel.onDidDispose(() => { if (state.panel === panel) state.panel = undefined; });
  }

  const repositoryKey = (repository) => repository.state.HEAD?.commit
    ? JSON.stringify([repository.state.HEAD.commit, repository.state.HEAD.name ?? null]) : null;

  function watch(repository) {
    const root = repository.rootUri.fsPath;
    if (repository.rootUri.scheme !== 'file' || repository.isUsingVirtualFileSystem || repositories.has(root)) return;
    const state = {
      initialized: repository.state.HEAD !== undefined,
      key: repositoryKey(repository),
      git: makeGit(root, gitApi.git.path),
      enabled: () => vscode.workspace.isTrusted
        && vscode.workspace.getConfiguration('inkwell', repository.rootUri).get('postCommit.enabled', false),
    };
    state.subscription = repository.state.onDidChange(() => {
      const next = repositoryKey(repository);
      if (!state.initialized) {
        state.initialized = true;
        state.key = next;
        return;
      }
      if (state.key === next) return;
      state.key = next;
      clear(state);
      if (!next || !state.enabled()) return;
      const expectedHead = repository.state.HEAD.commit;
      const controller = new AbortController();
      state.controller = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
      const configure = (signal) => postCommitConfiguration((key, fallback) => {
        const setting = vscode.workspace.getConfiguration('inkwell', repository.rootUri).inspect(key);
        return setting?.workspaceFolderValue ?? setting?.workspaceValue ?? setting?.globalValue ?? fallback;
      }, process.env, { signal });
      void (async () => {
        const result = await collectAdvisory({ git: state.git, expectedHead, enabled: state.enabled, configure, signal });
        if (!result || signal.aborted || state.controller !== controller || !state.enabled()
            || await sweetiebotOwnsPostCommit(state.git) || !await stillCurrent(state.git, result.commit)
            || signal.aborted || state.controller !== controller) return;
        state.result = result;
        show(state);
      })().catch(() => {
        if (!controller.signal.aborted && state.enabled()) {
          vscode.window.showInformationMessage('Inkwell SO: Post-commit feedback did not finish. No files were changed.');
        }
      }).finally(() => { if (state.controller === controller) state.controller = undefined; });
    });
    repositories.set(root, state);
  }

  function stop(repository) {
    const root = repository.rootUri.fsPath;
    const state = repositories.get(root);
    if (!state) return;
    clear(state);
    state.subscription.dispose();
    repositories.delete(root);
  }

  gitApi.repositories.forEach(watch);
  context.subscriptions.push(
    gitApi.onDidOpenRepository(watch),
    gitApi.onDidCloseRepository(stop),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('inkwell')) return;
      for (const state of repositories.values()) clear(state);
    }),
    { dispose() {
      for (const state of repositories.values()) { clear(state); state.subscription.dispose(); }
      repositories.clear();
    } },
    vscode.commands.registerCommand('inkwell.cancelPostCommit', () => {
      for (const state of repositories.values()) clear(state);
    }),
    vscode.commands.registerCommand('inkwell.reviewPostCommit', async () => {
      const available = [];
      for (const [root, state] of repositories) {
        const current = state.result;
        if (current && state.enabled() && !await sweetiebotOwnsPostCommit(state.git)
            && await stillCurrent(state.git, current.commit).catch(() => false)) {
          available.push({ label: root, state, current });
        } else if (current) clear(state);
      }
      const selected = available.length === 1 ? available[0] : await vscode.window.showQuickPick(
        available, { placeHolder: 'Choose a spellcheck review' },
      );
      if (selected?.state.result === selected?.current && selected) show(selected.state);
      else if (!available.length) vscode.window.showInformationMessage('Inkwell SO: No current spellcheck feedback.');
    })
  );
}

module.exports = { registerPostCommit, reviewHtml };
