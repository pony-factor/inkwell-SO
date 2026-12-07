import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { normalizePreferences } from './core.mjs';
import { DEFAULT_OLLAMA_MODEL, makeOllamaComplete } from './ollama.mjs';

export async function postCommitConfiguration(get = (_key, fallback) => fallback, env = process.env) {
  const file = path.join(env.XDG_CONFIG_HOME || path.join(homedir(), '.config'),
    'inkwell-so', 'post-commit.json');
  let saved;
  try {
    saved = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Could not read Inkwell post-commit preferences.');
    saved = {};
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    throw new TypeError('Expected an Inkwell post-commit preferences object.');
  }
  const preferences = normalizePreferences({
    dialect: get('spellcheck.dialect', saved.dialect ?? 'preserve'),
    sensitivity: get('spellcheck.sensitivity', saved.sensitivity ?? 'conservative'),
    customWords: get('spellcheck.customWords', saved.customWords ?? []),
    extraInstructions: saved.extraInstructions ?? ''
  });
  const model = get('ollama.model', saved.ollamaModel ?? env.OLLAMA_MODEL ?? DEFAULT_OLLAMA_MODEL);
  if (typeof model !== 'string' || !model.trim() || model.length > 160 || /[\r\n\0]/.test(model)) {
    throw new TypeError('Invalid Inkwell post-commit model name.');
  }
  const complete = makeOllamaComplete({ env: {
    OLLAMA_MODEL: model,
    OLLAMA_URL: get('ollama.url', saved.ollamaUrl ?? env.OLLAMA_URL ?? 'http://127.0.0.1:11434'),
    OLLAMA_TIMEOUT_MS: String(get('ollama.timeoutMs', saved.timeoutMs ?? env.OLLAMA_TIMEOUT_MS ?? 30_000))
  } });
  return { model, preferences, complete };
}
