import { readFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { normalizePreferences } from './core.mjs';
import { DEFAULT_OLLAMA_MODEL, makeOllamaComplete } from './ollama.mjs';

async function readPreferences(file) {
  let saved;
  try {
    saved = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('Could not read Inkwell post-commit preferences.');
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    throw new TypeError('Expected an Inkwell post-commit preferences object.');
  }
  return saved;
}

export function userPatchPath(env = process.env) {
  const data = env.XDG_DATA_HOME || (platform() === 'darwin'
    ? path.join(homedir(), 'Library', 'Application Support')
    : path.join(homedir(), '.local', 'share'));
  return path.join(data, 'inkwell-so', 'post-commit.patch.json');
}

export async function postCommitConfiguration(get = (_key, fallback) => fallback, env = process.env, { signal } = {}) {
  const file = path.join(env.XDG_CONFIG_HOME || path.join(homedir(), '.config'),
    'inkwell-so', 'post-commit.json');
  const base = await readPreferences(file);
  const patch = await readPreferences(userPatchPath(env));
  const saved = { ...base, ...patch };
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
  const preserveLineBreaks = saved.preserveLineBreaks ?? true;
  if (typeof preserveLineBreaks !== 'boolean') throw new TypeError('Invalid Inkwell line-break preference.');
  const reasoningEffort = saved.reasoningEffort;
  if (reasoningEffort !== undefined && !['default', 'low', 'medium', 'high'].includes(reasoningEffort)) {
    throw new TypeError('Invalid Inkwell reasoning effort.');
  }
  const complete = makeOllamaComplete({ reasoningEffort, signal, env: {
    OLLAMA_MODEL: model,
    OLLAMA_URL: get('ollama.url', saved.ollamaUrl ?? env.OLLAMA_URL ?? 'http://127.0.0.1:11434'),
    OLLAMA_TIMEOUT_MS: String(get('ollama.timeoutMs', saved.timeoutMs ?? env.OLLAMA_TIMEOUT_MS ?? 30_000))
  } });
  return { model, preferences: { ...preferences, preserveLineBreaks }, complete };
}
