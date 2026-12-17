import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { spellcheckText } from '../src/core.mjs';
import { makeOllamaComplete } from '../src/ollama.mjs';

const corpus = JSON.parse(readFileSync(new URL('./fixtures/correction-corpus.json', import.meta.url)));
for (const row of corpus) {
  test(`correction corpus: ${row.id}`, async () => {
    let calls = 0;
    const complete = makeOllamaComplete({
      env: { OLLAMA_URL: 'http://127.0.0.1:11434', OLLAMA_MODEL: 'inkwell:0.1.0' },
      fetchImpl: async (url, options) => {
        calls++;
        assert.equal(url, 'http://127.0.0.1:11434/api/chat');
        const { messages } = JSON.parse(options.body);
        let text = messages[1].content;
        assert.doesNotMatch(text, /teh_var|example\.test|@tehchives/);
        for (const [original, corrected] of row.replace || []) text = text.replace(original, corrected);
        return { ok: true, json: async () => ({ message: { content: row.candidate ?? text } }) };
      },
    });
    const result = await spellcheckText(row.input, row.prefs, complete, { standalone: false });
    assert.equal(result.corrected, row.expect);
    assert.equal(result.rejected, Boolean(row.rejected));
    assert.equal(calls, 1);
    if (row.expectNoModel) {
      const deterministic = await spellcheckText(row.input, row.prefs, async ({ text }) => text, { standalone: false });
      assert.equal(deterministic.corrected, row.expect);
    }
  });
}
