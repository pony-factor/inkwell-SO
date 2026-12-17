import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnose } from '../src/doctor.mjs';

test('offline configuration check distinguishes local model and missing hosted settings', () => {
  const local = diagnose({ LOCAL_DEV_MODE: '1', MODEL_PROVIDER: 'ollama' });
  assert.equal(local.mode, 'local');
  assert.deepEqual(local.problems, []);
  assert.match(local.notices[0], /not checked/);
  const hosted = diagnose({ HOST: '0.0.0.0', MODEL_PROVIDER: 'openai',
    GITHUB_PRIVATE_KEY: 'do-not-report-this-value' });
  assert.equal(hosted.mode, 'github');
  assert.ok(hosted.problems.length > 1);
  assert.doesNotMatch(JSON.stringify(hosted), /do-not-report/);
});
