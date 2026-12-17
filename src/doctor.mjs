import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { makeHandler } from './server.mjs';
import { DeliveryQueue } from './delivery-queue.mjs';

export function diagnose(env = process.env) {
  const problems = [], notices = [];
  const local = env.LOCAL_DEV_MODE === '1';
  const provider = env.MODEL_PROVIDER || 'openai';
  try { makeHandler({ env, store: {}, githubWebhook: null }); }
  catch { problems.push('Server or model configuration is invalid. Check HOST, APP_BASE_URL, OAuth credentials and model settings.'); }
  if (provider === 'openai' && !env.OPENAI_API_KEY) problems.push('OPENAI_API_KEY is missing.');
  if (provider === 'ollama') notices.push('Ollama reachability and model availability were not checked.');
  if (!local) {
    if (!/^\d+$/.test(env.GITHUB_APP_ID || '') || !env.GITHUB_WEBHOOK_SECRET) {
      problems.push('GitHub webhook credentials are incomplete.');
    }
    try {
      const key = env.GITHUB_PRIVATE_KEY_PATH ? readFileSync(env.GITHUB_PRIVATE_KEY_PATH)
        : (env.GITHUB_PRIVATE_KEY || '').replace(/\\n/g, '\n');
      if (createPrivateKey(key).asymmetricKeyType !== 'rsa') throw new Error('Expected RSA key');
    } catch { problems.push('GitHub App private key is missing, unreadable, or not RSA.'); }
    if (!env.GITHUB_DELIVERY_FILE) notices.push('GitHub delivery deduplication is in-memory only.');
  }
  const delivery = {};
  if (!local && env.GITHUB_DELIVERY_FILE) {
    try {
      for (const { state } of Object.values(new DeliveryQueue(env.GITHUB_DELIVERY_FILE).jobs)) {
        if (!['pending', 'sending', 'done', 'held', 'failed', 'expired'].includes(state)) {
          throw new Error('unexpected delivery state');
        }
        delivery[state] = (delivery[state] || 0) + 1;
      }
      if (delivery.sending || delivery.held || delivery.failed) notices.push('Some deliveries need operator review.');
    } catch { problems.push('Saved GitHub delivery queue could not be read.'); }
  }
  return { mode: local ? 'local' : 'github', provider, problems, notices, delivery };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = diagnose();
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = Number(report.problems.length > 0);
}
