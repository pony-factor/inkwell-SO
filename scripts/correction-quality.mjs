import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { spellcheckText } from '../src/core.mjs';
import { makeOllamaComplete } from '../src/ollama.mjs';

const rows = JSON.parse(readFileSync(new URL('../test/fixtures/correction-corpus.json', import.meta.url)));
const mode = process.argv[2] || 'fixture';
if (!['deterministic', 'fixture', 'ollama'].includes(mode) || process.argv.length > 3) {
  throw new Error('Usage: node scripts/correction-quality.mjs [deterministic|fixture|ollama]');
}
const completeLocally = mode === 'ollama' ? makeOllamaComplete() : undefined;
const repetitions = mode === 'ollama' ? 1 : 20;
const timings = [];
let exact = 0, unchangedExpected = 0, unwantedEdits = 0;
let editsExpected = 0, correctionsMatched = 0, incorrectEdits = 0, rejected = 0;
for (let repeat = 0; repeat < repetitions; repeat++) {
  for (const row of rows) {
    const complete = completeLocally || (async ({ text }) => {
      if (mode === 'deterministic') return text;
      for (const [from, to] of row.replace || []) text = text.replace(from, to);
      return row.candidate ?? text;
    });
    const start = performance.now();
    const result = await spellcheckText(row.input, row.prefs, complete, { standalone: false });
    timings.push(performance.now() - start);
    if (repeat > 0) continue;
    const matched = result.corrected === row.expect;
    exact += Number(matched);
    rejected += Number(result.rejected);
    if (row.input === row.expect) {
      unchangedExpected++;
      unwantedEdits += Number(result.changed);
    } else {
      editsExpected++;
      correctionsMatched += Number(matched);
      incorrectEdits += Number(result.changed && !matched);
    }
  }
}
timings.sort((left, right) => left - right);
const percentile = n => Number(timings[Math.ceil(timings.length * n) - 1].toFixed(3));
console.log(JSON.stringify({
  mode, cases: rows.length, exact, unchangedExpected, unwantedEdits,
  editsExpected, correctionsMatched, incorrectEdits, rejected,
  latency: { samples: timings.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) },
}, null, 2));
