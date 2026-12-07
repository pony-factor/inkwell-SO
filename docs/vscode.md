# VS Code local spellchecking

Inkwell SO includes a VS Code extension in the **repository root**. It
reuses the same spelling and formatting safeguards as the existing web app,
but calls your local Ollama instance directly. No Inkwell HTTP server or
OpenAI API key is required.

1. Install Ollama, run `ollama pull qwen3:4b`, then from the repository root run
   `ollama create inkwell:0.1.0 -f models/Modelfile` to register **Inkwell 0.1.0**.
2. Open this repository in VS Code and press **F5** to open an Extension
   Development Host, or run **Extensions: Install from VSIX** after packaging.
3. Select text in the editor, then invoke **Inkwell SO: Spellcheck Selection**
   from the Command Palette or use **Cmd+Option+Shift+S** on macOS
   (**Ctrl+Alt+Shift+S** elsewhere).
4. The default model is **Inkwell 0.1.0** (`inkwell:0.1.0`). Set
   `inkwell.ollama.model` to a different versioned Inkwell tag when you
   train a newer model. Your selections stay on the local machine.

To package from a checkout, run `npx @vscode/vsce package --no-dependencies`
(the packaging tool may need to be installed). The extension source is
`vscode/extension.cjs`; the root `package.json` is also the extension
manifest. The extension uses VS Code's UI extension host so localhost
normally refers to your own computer.

Only explicitly selected text is changed. The replacement is a single
undoable edit. If the document changes while the model is responding,
the result is discarded. Protected code, URLs, Markdown layout, and
custom words use the same safeguards as the web application.

Preferences available in VS Code settings: `inkwell.ollama.url`,
`inkwell.ollama.model`, `inkwell.ollama.timeoutMs`,
`inkwell.spellcheck.dialect`, `inkwell.spellcheck.sensitivity`,
and `inkwell.spellcheck.customWords`.

An active Ollama installation and the named downloaded model are required.
No claim is made that a custom spellchecking model has already been trained.

## Review Markdown spellcheck after commits

Enable **Inkwell SO › Post Commit: Enabled** in VS Code settings. You can
enable it for a workspace or set it to false in a workspace that needs an
exception. If you already use Sweetiebot’s post-commit spellchecker, turn off
that setting before enabling Inkwell’s workflow in the same checkout.

With VS Code open, a new local commit starts a check of the added and modified
lines in Markdown and MDX files. Inkwell uses the configured local Ollama model
and skips files with other edits. The review leaves proposals unstaged and
opens **Spellcheck Changes**. Edit a proposed line or clear its checkbox to
exclude it. **Revert** restores the reviewed lines. **Accept and Commit**
commits the selected corrections and follows the workspace’s Git post-commit
push setting. **Inkwell SO: Review Post-commit Spellcheck** reopens a closed
review in the same window session. After a window reload, any proposals still
on disk appear as regular unstaged changes in Source Control.

This workflow closes up em dash spacing in prose and formats straightforward
numeric ranges with en dashes. It preserves spaced em dash separators in
command lists. In `FULL_HELP_DOCS.md` it also removes trailing sentence
periods from checked command and option descriptions, leaving abbreviations
and ellipses intact.
