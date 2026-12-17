import { createHmac, createSign, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MAX_INPUT_LENGTH, spellcheckText } from './core.mjs';
import { commandFingerprint, DeliveryQueue } from './delivery-queue.mjs';

export function verifyWebhookSignature(body, signature, secret) {
  if (!secret || !Buffer.isBuffer(body) || typeof signature !== 'string' ||
      !/^sha256=[a-f\d]{64}$/.test(signature)) return false;
  const actual = Buffer.from(signature.slice(7), 'hex');
  const expected = createHmac('sha256', secret).update(body).digest();
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function appJWT(appId, key, now = Date.now()) {
  if (!/^\d+$/.test(String(appId)) || !key) throw new Error('GitHub App credentials required');
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const iat = Math.floor(now / 1000) - 60;
  const claims = Buffer.from(JSON.stringify({ iat, exp: iat + 540, iss: String(appId) })).toString('base64url');
  const data = `${header}.${claims}`;
  return `${data}.${createSign('RSA-SHA256').update(data).end().sign(key, 'base64url')}`;
}

function privateKey(env) {
  return env.GITHUB_PRIVATE_KEY_PATH ? readFileSync(env.GITHUB_PRIVATE_KEY_PATH, 'utf8') :
    (env.GITHUB_PRIVATE_KEY || '').replace(/\\n/g, '\n');
}

async function api(path, token, options = {}, fetchImpl = fetch) {
  const response = await fetchImpl(`https://api.github.com${path}`, {
    method: options.method || 'GET',
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'inkwell-so',
      ...(options.body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {})
  });
  if (!response.ok) throw new Error(`GitHub API HTTP ${response.status}`);
  return response.status === 204 ? {} : response.json();
}

export async function installationToken(installationId, repositoryName, env, fetchImpl = fetch) {
  const response = await api(`/app/installations/${installationId}/access_tokens`,
    appJWT(env.GITHUB_APP_ID, privateKey(env)),
    { method: 'POST', body: { repositories: [repositoryName] } }, fetchImpl);
  if (typeof response.token !== 'string') throw new Error('Missing installation token');
  return response.token;
}

export function commandText(body, fallback = '') {
  if (typeof body !== 'string') return null;
  const match = body.match(/^\/spellcheck(?:[ \t]+|\r?\n|$)([\s\S]*)$/i);
  return match ? ((match[1] || '').trim() || fallback || '') : null;
}

function fenced(text, language) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(m => m[0].length));
  const fence = '`'.repeat(Math.max(4, longest + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}

export function formatReply(result, style) {
  if (style === 'diff' && result.changed && !result.rejected) {
    const previous = result.original.split('\n');
    const changed = result.corrected.split('\n');
    const lines = changed.flatMap((line, i) =>
      line === previous[i] ? [' ' + line] : ['-' + previous[i], '+' + line]).join('\n');
    return fenced(lines, 'diff');
  }
  return fenced(result.corrected, 'text');
}

function eventCommand(name, event) {
  const issue = name === 'issue_comment' && event.action === 'created';
  const review = name === 'pull_request_review_comment' && event.action === 'created';
  if (!issue && !review) return;
  const user = event.comment?.user;
  if (!user || user.type === 'Bot' || !Number.isSafeInteger(user.id)) return;
  const fullName = event.repository?.full_name;
  const installationId = event.installation?.id;
  if (!/^[\w.-]+\/[\w.-]+$/.test(fullName || '') ||
      !Number.isSafeInteger(installationId)) return;
  const number = issue ? event.issue?.number : event.pull_request?.number;
  const commentId = event.comment.id;
  if (!Number.isSafeInteger(number) || !Number.isSafeInteger(commentId)) return;
  const text = commandText(event.comment.body, issue ? event.issue.body : '');
  if (text === null || !text.trim() || text.length > MAX_INPUT_LENGTH) return;
  return { issue, fullName, installationId, number, commentId, userId: user.id, text };
}

async function publishReply(command, text, token, { store, provider, fetchImpl }, beforeSend) {
  const { issue, fullName, number, commentId, userId } = command;
  const prefs = store.get(userId);
  const result = await spellcheckText(text, prefs, provider);
  const path = issue ? `/repos/${fullName}/issues/${number}/comments`
    : `/repos/${fullName}/pulls/${number}/comments/${commentId}/replies`;
  beforeSend?.();
  await api(path, token, { method: 'POST', body: { body: formatReply(result, prefs.githubReplyMode) } }, fetchImpl);
}

export async function processGitHubEvent(name, event, { store, provider, env = process.env,
  fetchImpl = fetch, getToken = installationToken }) {
  const command = eventCommand(name, event);
  if (!command) return false;
  const repo = command.fullName.split('/')[1];
  const token = await getToken(command.installationId, repo, env, fetchImpl);
  await publishReply(command, command.text, token, { store, provider, fetchImpl });
  return true;
}

export async function processQueuedGitHubCommand(command, beforeSend, { store, provider,
  env = process.env, fetchImpl = fetch, getToken = installationToken }) {
  const { issue, fullName, number, commentId, userId } = command;
  const repo = fullName.split('/')[1];
  const token = await getToken(command.installationId, repo, env, fetchImpl);
  let comment;
  try {
    comment = await api(`/repos/${fullName}/${issue ? 'issues' : 'pulls'}/comments/${commentId}`,
      token, {}, fetchImpl);
  } catch (error) {
    if (error.message === 'GitHub API HTTP 404') return false;
    throw error;
  }
  const expectedParent = `https://api.github.com/repos/${fullName}/${issue ? 'issues' : 'pulls'}/${number}`;
  if (comment.user?.id !== userId || comment.user?.type === 'Bot' ||
      (issue ? comment.issue_url : comment.pull_request_url)?.toLowerCase() !== expectedParent.toLowerCase()) {
    return false;
  }
  let text = commandText(comment.body);
  if (text === '' && issue) {
    const current = await api(`/repos/${fullName}/issues/${number}`, token, {}, fetchImpl);
    text = commandText(comment.body, current.body);
  }
  if (!text?.trim() || text.length > MAX_INPUT_LENGTH ||
      commandFingerprint(text, env.GITHUB_WEBHOOK_SECRET) !== command.fingerprint) return false;
  await publishReply(command, text, token, { store, provider, fetchImpl }, beforeSend);
  return true;
}

export function createGitHubWebhookHandler(env = process.env, {
  fetchImpl = fetch, getToken = installationToken, warn = console.error, intervalMs = 1000
} = {}) {
  const durable = env.GITHUB_DELIVERY_FILE ? new DeliveryQueue(env.GITHUB_DELIVERY_FILE) : null;
  const inFlight = new Set(), finished = new Set();
  let active = false, timer;
  const drain = async ({ store, provider }) => {
    if (active || !durable) return;
    active = true;
    try {
      while (await durable.runOne((job, beforeSend) => processQueuedGitHubCommand(job, beforeSend,
        { store, provider, env, fetchImpl, getToken }), warn)) { /* Drain ready jobs serially. */ }
    } catch { warn('Inkwell could not update the delivery queue. Check file access.'); }
    finally { active = false; }
  };
  const handle = async (req, res, { store, provider }) => {
    if (!env.GITHUB_APP_ID || !env.GITHUB_WEBHOOK_SECRET || !privateKey(env)) {
      res.writeHead(503); res.end('GitHub App not configured'); return;
    }
    let size = 0;
    const parts = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1_048_576) { res.writeHead(413); res.end('Too large'); return; }
      parts.push(chunk);
    }
    const body = Buffer.concat(parts);
    if (!verifyWebhookSignature(body, req.headers['x-hub-signature-256'], env.GITHUB_WEBHOOK_SECRET)) {
      res.writeHead(401); res.end('Signature invalid'); return;
    }
    let event;
    try { event = JSON.parse(body.toString('utf8')); }
    catch { res.writeHead(400); res.end('Invalid JSON'); return; }
    const id = req.headers['x-github-delivery'], name = req.headers['x-github-event'];
    if (typeof id !== 'string' || !/^[\w-]{16,100}$/.test(id) || typeof name !== 'string') {
      res.writeHead(400); res.end('Missing delivery headers'); return;
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      res.writeHead(400); res.end('Invalid webhook event'); return;
    }
    if (durable) {
      const command = eventCommand(name, event);
      if (!command) { res.writeHead(202); res.end('Ignored'); return; }
      const { text, ...reference } = command;
      let outcome;
      try {
        outcome = durable.accept(id, { ...reference, fingerprint: commandFingerprint(text, env.GITHUB_WEBHOOK_SECRET) });
      } catch {
        res.writeHead(503); res.end('Delivery queue unavailable'); return;
      }
      if (outcome === 'full') { res.writeHead(503); res.end('Delivery queue full'); return; }
      res.writeHead(202); res.end('Accepted');
      handle.start({ store, provider });
      void drain({ store, provider });
      return;
    }
    if (!inFlight.has(id) && !finished.has(id) && inFlight.size >= 100) {
      res.writeHead(503); res.end('Delivery queue full'); return;
    }
    res.writeHead(202); res.end('Accepted');
    if (inFlight.has(id) || finished.has(id)) return;
    inFlight.add(id);
    queueMicrotask(async () => {
      try {
        await processGitHubEvent(name, event, { store, provider, env, fetchImpl, getToken });
        finished.add(id);
        if (finished.size > 1000) finished.delete(finished.values().next().value);
      } catch { warn('GitHub spellcheck failed for delivery: ' + id); }
      finally { inFlight.delete(id); }
    });
  };
  handle.start = dependencies => {
    if (!durable || timer) return;
    timer = setInterval(() => void drain(dependencies), intervalMs);
    timer.unref();
    void drain(dependencies);
  };
  handle.close = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
  return handle;
}
