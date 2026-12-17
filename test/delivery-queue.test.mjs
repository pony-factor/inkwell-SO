import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DeliveryQueue, commandFingerprint } from '../src/delivery-queue.mjs';
import { createGitHubWebhookHandler, processQueuedGitHubCommand } from '../src/github.mjs';

const secret = 'local-test-secret';
const id = '02552cb2-963f-4780-aaaf-851266fcc589';
const fullName = 'pony-factor/inkwell-SO';
const text = 'Pleese verify my synthetic comment.';
const job = {
  issue: true, fullName, installationId: 1, number: 7, commentId: 45, userId: 8,
  fingerprint: commandFingerprint(text, secret)
};
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'inkwell-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return join(home, 'deliveries.json');
}

test('durably queues signed commands by reference and resumes after restart', async (t) => {
  const file = await fixture(t);
  const event = {
    action: 'created', installation: { id: 1 }, repository: { full_name: fullName },
    issue: { number: 7 }, comment: { id: 45, body: '/spellcheck\n' + text, user: { id: 8, type: 'User' } }
  };
  const body = Buffer.from(JSON.stringify(event));
  const req = Readable.from([body]);
  req.headers = {
    'x-github-delivery': id, 'x-github-event': 'issue_comment',
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex')
  };
  const env = {
    GITHUB_APP_ID: '1', GITHUB_WEBHOOK_SECRET: secret,
    GITHUB_PRIVATE_KEY: 'test-only stub', GITHUB_DELIVERY_FILE: file
  };
  const handle = createGitHubWebhookHandler(env, { getToken: () => new Promise(() => {}), intervalMs: 10000 });
  let status;
  await handle(req, { writeHead(value) { status = value; }, end() {} }, {});
  handle.close();
  assert.equal(status, 202);
  const stored = await readFile(file, 'utf8');
  assert.equal(stored.includes(text), false);
  assert.equal(stored.includes('/spellcheck'), false);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const queue = new DeliveryQueue(file);
  assert.equal(queue.accept(id, job), 'duplicate');
  const calls = [];
  await queue.runOne((command, markSending) => processQueuedGitHubCommand(command, markSending, {
    env, getToken: async () => 'test-token', store: { get: () => ({}) },
    provider: async ({ text }) => text.replace('Pleese', 'Please'),
    fetchImpl: async (url, options) => {
      calls.push([url, options.method]);
      if (options.method === 'POST') {
        assert.equal(JSON.parse(await readFile(file)).jobs[id].state, 'sending');
        assert.match(JSON.parse(options.body).body, /Please verify/);
      }
      return { ok: true, status: 200, json: async () => ({
        user: { id: 8, type: 'User' }, issue_url: 'https://api.github.com/repos/' + fullName + '/issues/7',
        body: '/spellcheck\n' + text
      }) };
    }
  }));
  assert.equal(queue.jobs[id].state, 'done');
  assert.deepEqual(calls.map(call => call[1]), ['GET', 'POST']);
});

test('queued command does not send edited text or an unmatched thread to a model', async () => {
  for (const [body, parent] of [
    ['/spellcheck\nThis was edited.', '/issues/7'],
    ['/spellcheck\n' + text, '/issues/999']
  ]) {
    assert.equal(await processQueuedGitHubCommand(job, assert.fail, {
      env: { GITHUB_WEBHOOK_SECRET: secret },
      getToken: async () => 'test-token',
      provider: assert.fail,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
        user: { id: 8, type: 'User' }, issue_url: 'https://api.github.com/repos/' + fullName + parent, body
      }) })
    }), false);
  }
});

test('retries before posting and holds ambiguous sends rather than posting twice', async (t) => {
  const file = await fixture(t);
  let now = 1000;
  const queue = new DeliveryQueue(file, { now: () => now });
  queue.accept(id, job);
  assert.equal(await queue.runOne(() => { throw new Error('before send'); }), true);
  assert.equal(queue.jobs[id].attempts, 1);
  assert.equal(await queue.runOne(assert.fail), false);
  now += 16000;
  await queue.runOne((_, sending) => {
    sending();
    throw new Error('remote response uncertain');
  }, () => {});
  const after = new DeliveryQueue(file, { now: () => now });
  assert.equal(after.jobs[id].state, 'held');
  assert.equal(after.accept(id, job), 'duplicate');
  assert.equal(await after.runOne(assert.fail), false);
});
