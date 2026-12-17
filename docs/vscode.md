# VS Code local spellchecking

Inkwell SO includes a VS Code extension in the **repository root**. It reuses the same spelling and formatting safeguards as the existing web app, but calls your local Ollama instance directly. No Inkwell HTTP server or OpenAI API key is required.

1. Install Ollama, run `ollama pull qwen3:4b`, then from the repository root run `ollama create inkwell:0.1.0 -f models/Modelfile` to register **Inkwell 0.1.0**.
2. Open this repository in VS Code and press **F5** to open an Extension Development Host, or run **Extensions: Install from VSIX** after packaging.
3. Select text in the editor, then invoke **Inkwell SO: Spellcheck Selection** from the Command Palette or use **Cmd+Option+Shift+S** on macOS (**Ctrl+Alt+Shift+S** elsewhere).
4. The default model is **Inkwell 0.1.0** (`inkwell:0.1.0`). Set `inkwell.ollama.model` to a different versioned Inkwell tag when you train a newer model. Your selections stay on the local machine.

To package from a checkout, run `npx @vscode/vsce package --no-dependencies` (the packaging tool may need to be installed). The extension source is `vscode/extension.cjs`; the root `package.json` is also the extension manifest. The extension uses VS Code's UI extension host so localhost normally refers to your own computer.

Only explicitly selected text is changed. The replacement is a single undoable edit. If the document changes while the model is responding, the result is discarded. Protected code, URLs, Markdown layout, and custom words use the same safeguards as the web application.

Preferences available in VS Code settings: `inkwell.ollama.url`, `inkwell.ollama.model`, `inkwell.ollama.timeoutMs`, `inkwell.spellcheck.dialect`, `inkwell.spellcheck.sensitivity`, and `inkwell.spellcheck.customWords`.

An active Ollama installation and the named downloaded model are required. No claim is made that a custom spellchecking model has already been trained.

## Review Markdown spellcheck after commits

Enable **Inkwell SO › Post Commit: Enabled** in VS Code settings. You can enable it for a workspace or set it to false in a workspace that needs an exception. When Sweetiebot’s global post-commit setting is enabled, Sweetiebot handles scheduling and review and calls Inkwell for corrections.

With VS Code open, a new local commit (including one made by Sweetiebot) starts a review in the background when Inkwell owns the post-commit path. Sweetiebot’s provisional commits wait for the finalized commit message; a checkout, pull, rebase, or pre-existing HEAD does not start a review. Inkwell reads changed Markdown lines from the committed blobs, not the working tree, and calls only the configured loopback Ollama service. It opens **Spellcheck Feedback** with the commit ID and suggested text. This review is read-only: it does not edit, stage, commit, or push. Copy any suggestion you want to apply yourself.

For read-only reviews, enable **Inkwell SO › Post Commit: Enabled** and leave Sweetiebot’s separate **Post-commit Markdown spellcheck** toggle off. If both are on, Sweetiebot owns scheduling and retains its separate native review behavior described below. Inkwell does not start a second review.

Inkwell cancels its feedback when HEAD or its settings change, or when the repository closes. Use **Inkwell SO: Cancel Post-commit Feedback** to cancel manually, and **Inkwell SO: Review Post-commit Spellcheck** to reopen feedback for the current commit in this window. An overall two-minute limit bounds the review. A tiny marker in Git’s common metadata directory claims a commit across windows and reloads; no prose is persisted there, and a canceled or failed attempt does not retry automatically.

This workflow closes up em dash spacing in prose and formats straightforward numeric ranges with en dashes. It preserves spaced em dash separators in command lists. In `FULL_HELP_DOCS.md` it also removes trailing sentence periods from checked command and option descriptions, leaving abbreviations and ellipses intact.


### Use Inkwell from Sweetiebot

Keep this checkout locally and enable **Post-commit Markdown spellcheck** in Sweetiebot. Sweetiebot looks for `~/GitHub/pony-factor/inkwell-SO` by default. For a different checkout, set **Inkwell SO checkout** in Sweetiebot settings or set the global Git key `sweetiebot.inkwell-checkout` to its absolute path.

Configure shared post-commit preferences in `~/.config/inkwell-so/post-commit.json` (or under `$XDG_CONFIG_HOME`). All fields are optional. The background worker can use them without starting the Inkwell VS Code extension or web server. For personal overrides, use `~/Library/Application Support/inkwell-so/post-commit.patch.json` on macOS, `~/.local/share/inkwell-so/post-commit.patch.json` on other platforms, or the same relative path under `$XDG_DATA_HOME`. The user patch overrides the base profile. Put personal instructions in the patch to keep them out of the base config.

```json
{
  "ollamaModel": "inkwell:0.1.0",
  "ollamaUrl": "http://127.0.0.1:11434",
  "timeoutMs": 30000,
  "dialect": "preserve",
  "sensitivity": "conservative",
  "customWords": ["Instinet"],
  "preserveLineBreaks": true,
  "reasoningEffort": "default"
}
```

Set `preserveLineBreaks` to `false` to allow clear soft-wrap joins in changed prose. `reasoningEffort` accepts `default`, `low`, `medium`, and `high` when the model supports those levels. Use `extraInstructions` in the user patch for personal terminology and guidance. For a standalone Inkwell review, explicit VS Code settings override the corresponding shared preferences. Sweetiebot's background worker uses the shared preferences directly. It sends document text and committed line ranges over standard input to Inkwell, which uses the configured local Ollama model. Sweetiebot applies the returned corrections, opens its review window, and handles the eventual commit or revert.
