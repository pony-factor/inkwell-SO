# Sweetiebot post-commit spellcheck integration

## Current behavior

Inkwell SO exposes `spellcheckText` in `src/core.mjs`. It accepts text, a preference object, an injected completion provider, and an optional `standalone` mode. For changed Markdown, use `standalone: false` to avoid standalone title emoji and punctuation rules. The core returns `original`, `corrected`, `changed`, and `rejected`. A rejected response must never become a suggestion.

The Inkwell VS Code extension and Sweetiebot each have their own post-commit review. The integration should share the spelling engine, not enable a second commit observer.

## Trigger and review

- Keep Sweetiebot's existing global and repository opt-ins and off-by-default setting.
- Let Sweetiebot own commit detection. Deduplicate by repository and full commit SHA; do not infer a new commit from a branch checkout. Read the committed snapshot even when the worktree moves later.
- Queue a local review once the commit succeeds. Do not wait for inference before reporting the commit as successful. Report queued work promptly, then surface suggestions or a local unavailability message in the existing review UI.
- Check only eligible changed Markdown prose. Review is advisory: no automatic worktree edits, staging, commit, or push.

## Local engine contract

Use an explicitly configured local adapter backed by the Inkwell core. Keep Sweetiebot's verified local transport and require an affirmative no-cloud check before transmitting any input. A loopback URL alone is not evidence of a no-cloud daemon or a local model. Do not inherit web provider settings, pass credentials, upload commit text, or log raw input or completions. Missing adapter/model, unsafe response, timeout, and unavailable local inference are distinct outcomes; preserve the current local Sweetiebot engine when the optional adapter is missing, and never fall back to a cloud provider. Set a bounded deadline and cancel stale work.

## Acceptance corpus

Use synthetic prose with deliberately known outputs. With the conservative style, check both correction and preservation:

| Input | Expected |
| --- | --- |
| The coimmit completed. | The commit completed. |
| I recived the test report. | I received the test report. |
| Shoudl we rerun the checks? | Should we rerun the checks? |
| Hey, teh checks passed. | Hey, the checks passed. |
| This should work in the same way. | Unchanged |
| Stellar, Soroban, BlockTransfer, GitHub, and Inkwell work with CI. | Unchanged with project vocabulary |
| The real-time checks run on a read-only branch. | Unchanged |
| The commmit uses `--force-with-lease`, not `--force`. | Correct prose; preserve both options |

Also cover fenced code, URL destinations, ambiguity, Markdown line structure, unsafe token deletion/reordering, multiple commits arriving before a response, repeated Git notifications, failure and disabled cases. Unit tests with fake completions verify policy, but cannot establish correction quality. Run a separate opt-in local-model benchmark and report per-case results, false positives on unchanged examples, and cold/warm latency without recording private text. Do not claim benchmark success based on fake completions.
