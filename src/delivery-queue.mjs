import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const MAX_QUEUE = 1000;
const MAX_ATTEMPTS = 3;
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

export const commandFingerprint = (command, secret) =>
  createHmac('sha256', secret).update('inkwell-command-v1\0').update(command).digest('hex');

export class DeliveryQueue {
  constructor(path, { now = Date.now } = {}) {
    this.path = resolve(path);
    this.now = now;
    try {
      const state = JSON.parse(readFileSync(this.path, 'utf8'));
      if (state.version !== 1 || !state.jobs || typeof state.jobs !== 'object' ||
          Array.isArray(state.jobs)) throw new Error('Invalid delivery queue');
      this.jobs = state.jobs;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.jobs = {};
    }
  }

  write(jobs) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = this.path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify({ version: 1, jobs }) + '\n', { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temp, this.path);
      this.jobs = jobs;
    } finally {
      rmSync(temp, { force: true });
    }
  }

  accept(id, command) {
    if (Object.hasOwn(this.jobs, id)) return 'duplicate';
    const now = this.now();
    const jobs = Object.fromEntries(Object.entries(this.jobs).filter(([, job]) =>
      job.state === 'pending' || now - job.updated < MAX_AGE));
    if (Object.keys(jobs).length >= MAX_QUEUE) return 'full';
    jobs[id] = { ...command, state: 'pending', attempts: 0, after: now, updated: now };
    this.write(jobs);
    return 'accepted';
  }

  revise(id, state, fields = {}) {
    this.write({ ...this.jobs, [id]: { ...this.jobs[id], ...fields, state, updated: this.now() } });
  }

  async runOne(run, warn = console.error) {
    const next = Object.entries(this.jobs).find(([, job]) =>
      job.state === 'pending' && job.after <= this.now());
    if (!next) return false;
    const [id, job] = next;
    if (this.now() - job.updated > MAX_AGE) {
      this.revise(id, 'expired');
      return true;
    }
    try {
      await run(job, () => this.revise(id, 'sending'));
      this.revise(id, 'done');
    } catch {
      const attempts = job.attempts + 1;
      if (this.jobs[id].state === 'sending') {
        // The HTTP request outcome may be ambiguous; never send again automatically.
        this.revise(id, 'held', { attempts });
        warn('Inkwell delivery needs manual confirmation: ' + id);
      } else if (attempts >= MAX_ATTEMPTS) {
        this.revise(id, 'failed', { attempts });
        warn('Inkwell delivery exhausted retries: ' + id);
      } else {
        this.revise(id, 'pending', { attempts, after: this.now() + 15_000 * 2 ** (attempts - 1) });
      }
    }
    return true;
  }
}
