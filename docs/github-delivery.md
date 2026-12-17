# GitHub delivery and recovery

Set `GITHUB_DELIVERY_FILE=/private/persistent/path/github-deliveries.json` to opt into the on-disk queue; keep it outside the served tree and in a directory writable only by the service. Run only one Inkwell process per queue file; use an actual shared queue and store before running multiple workers. Back up the preference file separately.

Inkwell authenticates each signed GitHub delivery and saves the numeric identifiers, repository, keyed fingerprint, and status before acknowledging an eligible command. It re-reads the source from GitHub with a scoped installation token and checks that it still belongs to the same author and thread and matches the original request. Deleted or edited commands are skipped. No comment, description, correction, or token is stored in the queue file. Keep the webhook secret stable while pending deliveries drain; rotating it invalidates existing fingerprints.

- Pending deliveries resume on startup. Failures before posting retry twice with backoff. Delete nothing just to make a pending delivery run sooner.
- Before posting, Inkwell marks the delivery as `sending`. An ambiguous POST result becomes `held`; an interruption after the mark may leave it `sending`. Neither is automatically repeated. Use GitHub's delivery log and the comment thread to check whether a reply exists; if there is no reply, submit a fresh command. The process only acts on new explicitly invoked commands.
- Use `npm run doctor` for aggregate state counts. Queue diagnostics and the service do not log text. The file is bounded to 1,000 entries, and terminal records are pruned after seven days as new deliveries arrive. A full or unavailable queue returns 503 before acknowledging the command. [GitHub does not automatically redeliver failed webhooks](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries); follow the installation's approved redelivery process.

If no queue file is configured, webhook acceptance and duplicate suppression are process-local. A health check validates neither credentials with GitHub nor model readiness.
