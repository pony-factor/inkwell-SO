const { randomBytes } = require('node:crypto');

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function reviewHtml(files, nonce) {
  const groups = files.map(({ file, corrections }) => `<fieldset><legend>${escapeHtml(file)}</legend>
    ${corrections.map(({ index, before, after }) => `<section>
      <label><input type="checkbox" checked> Line ${index + 1}</label>
      <pre>${escapeHtml(before)}</pre>
      <input type="text" aria-label="Correction for line ${index + 1}" value="${escapeHtml(after)}">
    </section>`).join('')}</fieldset>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
    <style nonce="${nonce}">
      body { padding: 16px; }
      fieldset { margin: 16px 0; border: 1px solid var(--vscode-panel-border); }
      section { margin: 12px 0; }
      pre { margin: 4px 0; white-space: pre-wrap; overflow-wrap: anywhere;
            background: var(--vscode-diffEditor-removedTextBackground); }
      input[type=text] { width: 100%; box-sizing: border-box; color: var(--vscode-input-foreground);
        background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border); }
      section input[type=text] { font-family: var(--vscode-editor-font-family);
        background: var(--vscode-diffEditor-insertedTextBackground, var(--vscode-input-background)); }
      footer { display: flex; justify-content: space-between; margin-top: 16px; }
      button { padding: 5px 12px; border: 0; color: var(--vscode-button-foreground);
        background: var(--vscode-button-background); cursor: pointer; }
      #status { color: var(--vscode-errorForeground); }
    </style></head><body><h1>Spellcheck Changes</h1>
    ${groups}
    <label for="description">Optional commit description</label>
    <input type="text" id="description">
    <p id="status" role="status"></p>
    <footer><button id="revert">Revert</button><button id="accept">Accept and Commit</button></footer>
    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const buttons = [...document.querySelectorAll('button')];
      const status = document.getElementById('status');
      for (const button of buttons) button.addEventListener('click', () => {
        const values = Array.from(document.querySelectorAll('section'), row =>
          row.querySelector('input[type=checkbox]').checked ? row.querySelector('input[type=text]').value : null);
        for (const control of buttons) control.disabled = true;
        status.textContent = '';
        vscode.postMessage({ action: button.id, values, description: document.getElementById('description').value });
      });
      window.addEventListener('message', ({data}) => {
        status.textContent = data.error || '';
        for (const control of buttons) control.disabled = false;
      });
    </script></body></html>`;
}

function showReview(vscode, files, finish) {
  const panel = vscode.window.createWebviewPanel(
    'inkwell.postCommitReview', 'Spellcheck Changes', vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] }
  );
  panel.webview.html = reviewHtml(files, randomBytes(16).toString('hex'));
  let acting = false;
  panel.webview.onDidReceiveMessage(async message => {
    if (!['accept', 'revert'].includes(message?.action) || acting) return;
    acting = true;
    try {
      await finish(message);
      panel.dispose();
    } catch (error) {
      await panel.webview.postMessage({ error: error.message });
    } finally {
      acting = false;
    }
  });
  return panel;
}

async function registerPostCommit(vscode, context) {
  const extension = vscode.extensions.getExtension('vscode.git');
  if (!extension) return;
  const exports = await extension.activate();
  // The Git extension may be installed while Git support is disabled.
  if (!exports.enabled) return;
  const gitApi = exports.getAPI(1);
  const engine = await import('../src/post-commit.mjs');
  const { makeOllamaComplete } = await import('../src/ollama.mjs');
  const executable = gitApi.git.path;
  const repositories = new Map();
  const sessions = new Map();
  const dirty = file => vscode.workspace.textDocuments.some(document =>
    document.uri.scheme === 'file' && document.uri.fsPath === file && document.isDirty);

  async function verify(session, expected) {
    const { git, root, commit, files } = session;
    const head = (await git('rev-parse', 'HEAD')).trim();
    const branch = (await git('symbolic-ref', '--quiet', 'HEAD').catch(() => '')).trim();
    if (head !== commit.head || branch !== commit.branch) throw new Error('The active branch or commit changed.');
    for (const file of files) {
      if (dirty(file.absolute) || await engine.readMarkdown(root, file.absolute) !== expected(file) ||
          await git('diff', '--cached', '--name-only', '--no-ext-diff', '--', file.file)) {
        throw new Error('A reviewed file has changed since this review opened.');
      }
    }
  }

  async function finish(session, message) {
    const { action, values, description } = message;
    const { files, git, root, repository } = session;
    await verify(session, engine.proposedText);
    let chosen = [];
    if (action === 'accept') {
      const count = files.reduce((total, { corrections }) => total + corrections.length, 0);
      if (!Array.isArray(values) || values.length !== count ||
          values.some(value => value !== null && (typeof value !== 'string' || /[\r\n\0]/.test(value))) ||
          typeof description !== 'string' || description.includes('\0')) {
        throw new Error('Invalid review edits.');
      }
      let position = 0;
      chosen = files.map(file => ({
        ...file,
        corrections: file.corrections.map(correction => ({
          ...correction, after: values[position++] ?? correction.before
        })).filter(({ before, after }) => before !== after)
      }));
    }

    // Replace only the reviewed proposal lines. Git checks every hunk before writing.
    const edited = files.map((file, fileIndex) => ({
      ...file,
      corrections: file.corrections.map(correction => ({
        ...correction,
        before: correction.after,
        after: chosen[fileIndex]?.corrections.find(({ index }) => index === correction.index)?.after ?? correction.before
      })).filter(({ before, after }) => before !== after)
    }));
    await engine.applyReviewPatch(root, executable, engine.reviewPatch(edited));
    const paths = chosen.filter(({ corrections }) => corrections.length).map(({ file }) => file);
    const selectedText = file => engine.proposedText(chosen.find(item => item.file === file.file));
    if (paths.length) {
      const args = ['commit', '--only', '--cleanup=verbatim', '-m', engine.REVIEW_TITLE];
      if (description.trim()) args.push('-m', description.trim());
      args.push('-m', 'Spellchecked-with: Inkwell SO (' + session.model + ')');
      try {
        await verify(session, selectedText);
        await git(...args, '--', ...paths);
      } catch (error) {
        // Restore the preview only while its edited content and branch still match.
        try {
          await verify(session, selectedText);
          await engine.applyReviewPatch(root, executable, engine.reviewPatch(edited, true));
        } catch {
          sessions.delete(root);
          throw new Error(error.message + ' The selected edits remain in the working tree.');
        }
        throw error;
      }
    }
    sessions.delete(root);
    if (paths.length && vscode.workspace.getConfiguration('git', repository.rootUri).get('postCommitCommand') === 'push') {
      try {
        const branch = (await git('symbolic-ref', '--quiet', 'HEAD')).trim();
        if (branch !== session.commit.branch) throw new Error('The active branch changed.');
        await repository.push();
      } catch (error) {
        vscode.window.showErrorMessage('Inkwell SO: Corrections committed locally. Push failed. ' + error.message);
      }
    }
  }

  async function check(repository, expectedHead) {
    const root = repository.rootUri.fsPath;
    const uri = repository.rootUri;
    const config = vscode.workspace.getConfiguration('inkwell', uri);
    if (!vscode.workspace.isTrusted || !config.get('postCommit.enabled', false) || sessions.has(root)) return;
    const git = engine.makeGit(root, executable);
    const commit = await engine.currentCommit(git);
    if (!commit || commit.head !== expectedHead) return;

    const model = config.get('ollama.model', 'inkwell:0.1.0');
    const complete = makeOllamaComplete({ env: {
      OLLAMA_URL: config.get('ollama.url', 'http://127.0.0.1:11434'),
      OLLAMA_MODEL: model,
      OLLAMA_TIMEOUT_MS: String(config.get('ollama.timeoutMs', 30_000))
    } });
    const preferences = {
      dialect: config.get('spellcheck.dialect', 'preserve'),
      sensitivity: config.get('spellcheck.sensitivity', 'conservative'),
      customWords: config.get('spellcheck.customWords', [])
    };
    const files = await engine.collectReview(root, git, commit, preferences, complete, dirty);
    if (!files.length || !vscode.workspace.getConfiguration('inkwell', uri).get('postCommit.enabled', false)) return;

    const session = { root, commit, files, git, repository, model: model.replace(/[\r\n\0]/g, '') };
    await verify(session, file => file.original);
    await engine.applyReviewPatch(root, executable, engine.reviewPatch(files));
    sessions.set(root, session);
    openReview(session);
  }

  function openReview(session) {
    if (session.panel) {
      session.panel.reveal();
      return;
    }
    session.panel = showReview(vscode, session.files, message => finish(session, message));
    session.panel.onDidDispose(() => { session.panel = undefined; });
  }

  function watch(repository) {
    const root = repository.rootUri.fsPath;
    if (repository.rootUri.scheme !== 'file' || repository.isUsingVirtualFileSystem || repositories.has(root)) return;
    let initialized = repository.state.HEAD !== undefined;
    let head = repository.state.HEAD?.commit;
    let pending;
    let checking = false;
    const subscription = repository.state.onDidChange(async () => {
      const next = repository.state.HEAD?.commit;
      if (!initialized) {
        // The first status refresh may merely be loading an existing checkout.
        initialized = true;
        head = next;
        return;
      }
      if (!next || next === head) return;
      head = next;
      pending = next;
      if (checking) return;
      checking = true;
      try {
        while (pending) {
          const expected = pending;
          pending = undefined;
          await check(repository, expected);
        }
      } catch (error) {
        vscode.window.showWarningMessage('Inkwell SO: Post-commit spellcheck skipped. ' + error.message);
      } finally {
        checking = false;
      }
    });
    repositories.set(root, subscription);
  }

  gitApi.repositories.forEach(watch);
  context.subscriptions.push(
    gitApi.onDidOpenRepository(watch),
    gitApi.onDidCloseRepository(repository => {
      const root = repository.rootUri.fsPath;
      repositories.get(root)?.dispose();
      repositories.delete(root);
    }),
    { dispose() { for (const subscription of repositories.values()) subscription.dispose(); } },
    vscode.commands.registerCommand('inkwell.reviewPostCommit', async () => {
      const available = [...sessions.values()];
      const selected = available.length === 1 ? available[0] : await vscode.window.showQuickPick(
        available.map(session => ({ label: session.root, session })), { placeHolder: 'Choose a spellcheck review' }
      ).then(item => item?.session);
      if (selected) openReview(selected);
      else if (!available.length) vscode.window.showInformationMessage('Inkwell SO: No pending spellcheck reviews.');
    })
  );
}

module.exports = { registerPostCommit, reviewHtml };
