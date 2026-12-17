# Inkwell SO · Spellcheck Pony

A **Spellcheck Only** application with a portable prompt, personal spelling preferences, a web interface, and a webhook integration for **[Spellcheck Pony](https://github.com/apps/spellcheck-pony)**.

The spellchecker corrects clear mistakes and applies the [Spellcheck Only formatting rules](prompts/spellcheck-only.md). It cleans tracking tags and trailing slashes from links, shortens YouTube links, and repairs unfinished Markdown links. It protects code, dates, usernames, and line layout. Standalone inputs of eight words or fewer get a relevant emoji and no ending punctuation. Post-commit Markdown review applies the prose and link rules to changed lines.

## Run locally

Requires **Node.js 20+** and a model provider: either an OpenAI API key or a local Ollama installation. There are no npm runtime dependencies.

```sh
cp .env.example .env
# Set OPENAI_API_KEY inside .env
set -a; . ./.env; set +a
npm start
npm test
```

For fully local spellchecking, install [Ollama](https://ollama.com/), run `ollama pull qwen3:4b` and `ollama create inkwell:0.1.0 -f models/Modelfile`, then set `MODEL_PROVIDER=ollama` instead of providing an OpenAI API key. Open **http://127.0.0.1:3000**. `LOCAL_DEV_MODE=1` runs without GitHub sign-in **only on loopback**; never expose this mode to the internet. See [local Ollama setup](docs/local-ollama.md).

The interface offers spelling convention, sensitivity, protected project words, additional spelling preferences, and GitHub reply style. Settings persist by numeric GitHub user ID in `data/users.json` (or `DATA_FILE`) and apply to both the browser and GitHub comment commands. Local development uses a separate `local` profile.

## Use locally inside VS Code

The same spellchecking core runs as a local VS Code extension, with no Inkwell
server or hosted model required. Run `ollama pull qwen3:4b` and
`ollama create inkwell:0.1.0 -f models/Modelfile`, open this repository in
VS Code, and press **F5** to start an Extension Development Host.
Select text and run **Inkwell SO: Spellcheck Selection** from the Command
Palette, or use **Cmd+Option+Shift+S** on macOS.

The extension replaces only selected text, makes one undoable edit, and
discards stale responses if the document changes. Configure the local model
using `inkwell.ollama.model`. See [VS Code setup](docs/vscode.md).

The model is named **Inkwell 0.1.0** and registered in Ollama as
`inkwell:0.1.0`. The first release is a prompt-based preset of Qwen3, *not*
a fine-tuned model. Subsequent trained releases should use numbered tags.
See the [training-data and evaluation workflow](docs/training.md). The
repository does not include trained weights.

## Configure the existing GitHub App

The registration at **https://github.com/apps/spellcheck-pony** must be configured by its owner; adding application code does not change GitHub App settings or deploy an endpoint.

1. Deploy this Node.js server on a reachable **HTTPS** host. Set `HOST=0.0.0.0`, `APP_BASE_URL=https://YOUR-DOMAIN` and a private, durable `DATA_FILE`. Disable `LOCAL_DEV_MODE`. A single-process JSON store is supplied; use a database for horizontal scaling.
2. In Spellcheck Pony's GitHub App settings, configure the **user authorization callback URL** as `https://YOUR-DOMAIN/auth/callback`. Copy its **Client ID** to `GITHUB_CLIENT_ID`; set `GITHUB_CLIENT_SECRET` and a random `SESSION_SECRET` of at least 32 characters.
3. Enable webhooks with URL `https://YOUR-DOMAIN/api/github/webhook`; set a random secret and `GITHUB_WEBHOOK_SECRET` to the same value. Subscribe to **Issue comment** and **Pull request review comment** events.
4. Grant repository **Issues: Read & write** (conversation replies) and **Pull requests: Read & write** (inline review replies); use GitHub's least-privilege setting for other permissions. Set `GITHUB_APP_ID`, and the generated private key at `GITHUB_PRIVATE_KEY_PATH` (or the escaped PEM string at `GITHUB_PRIVATE_KEY`).
5. Set `OPENAI_API_KEY`. Install or update [Spellcheck Pony](https://github.com/apps/spellcheck-pony/installations/new) for your repositories. Sign in with GitHub through the deployed interface to save preferences.

**Installing an App is different from authorizing its user sign-in, configuring webhooks, or deploying its server.** This repository contains code for all the endpoints, but **the live App is not activated until those settings and credentials are supplied by its administrator.** Never commit API keys or private keys.

GitHub documentation: [GitHub App webhook quickstart](https://docs.github.com/en/apps/creating-github-apps/writing-code-for-a-github-app/building-a-github-app-that-responds-to-webhook-events) and [setup URL](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url).

## Use it from GitHub

Add an issue or PR conversation comment containing:

```text
/spellcheck
Pleese reveiw my documment.
```

The app uses **the comment author's** saved preferences. If the entire comment is `/spellcheck`, it checks the issue or PR **description** instead. Inline PR review commands need text after the command. Only new, explicitly invoked, non-bot comments trigger replies; the bot does not edit anyone's original text.

GitHub replies contain one code block with the corrected text or, if selected, a line-oriented diff. Webhooks are authenticated using GitHub's SHA-256 signature and app installation tokens are limited to the event's repository. Webhooks are acknowledged before potentially slow model processing.

For a single instance with private persistent storage, set `GITHUB_DELIVERY_FILE` to enable the [restart-safe GitHub delivery queue](docs/github-delivery.md). With that setting unset, deduplication remains in-process. Run `npm run doctor` with the intended environment to check local setup and inspect counts by delivery status without sending requests or printing secrets. Local development mode does not expose the production webhook.

In the browser, clicking **Spellcheck** sends text to the provider listed above the button. Editing the input or clicking **Cancel** clears any pending result; cancellation stops the browser from waiting but cannot recall text already sent. Review the result before choosing **Use result** or **Copy result**.

## HTTP endpoints

- `GET /healthz` — process health; **not** proof the GitHub App is installed or working.
- `GET /api/me` — signed-in GitHub user.
- `GET/POST /api/preferences` — individual vocabulary and settings.
- `POST /api/spellcheck` — input JSON `{"text":"..."}`, response `{original,corrected,changed,rejected}`.
- `POST /api/github/webhook` — signed GitHub delivery.
- `prompts/spellcheck-only.md` — portable canonical prompt, usable without a server.

Submitted text isn't saved by the service. If enabled, the GitHub queue persists work references and keyed fingerprints, not comments or descriptions. With the OpenAI provider, **it is sent to OpenAI**; with the local Ollama provider, it is sent only to the configured loopback Ollama instance. Session cookies are HttpOnly and SameSite; public login requires HTTPS. This project is an implementation starter, not a deployed service.
