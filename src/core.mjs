import { readFileSync } from 'node:fs';
import { CODE_OR_COMMENT, PROTECTED_LINK, formatLinks, formatProse } from './formatting.mjs';

export const PROMPT = readFileSync(new URL('../prompts/spellcheck-only.md', import.meta.url), 'utf8');
export const DEFAULT_PREFERENCES = Object.freeze({
  dialect: 'preserve',
  sensitivity: 'conservative',
  customWords: [],
  extraInstructions: '',
  githubReplyMode: 'corrected'
});
const DIALECTS = new Set(['preserve', 'en-US', 'en-GB']);
const SENSITIVITIES = new Set(['conservative', 'standard']);
const REPLY_MODES = new Set(['corrected', 'diff']);
export const MAX_INPUT_LENGTH = 12_000;

// Normalize untrusted per-user configuration, including values read from disk.
export function normalizePreferences(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Expected a preferences object');
  const value = { ...DEFAULT_PREFERENCES, ...input };
  if (!DIALECTS.has(value.dialect)) throw new TypeError('Invalid dialect');
  if (!SENSITIVITIES.has(value.sensitivity)) throw new TypeError('Invalid sensitivity');
  if (!REPLY_MODES.has(value.githubReplyMode)) throw new TypeError('Invalid GitHub reply mode');
  if (!Array.isArray(value.customWords) || value.customWords.length > 100 ||
      value.customWords.some((word) => typeof word !== 'string' || !word.trim() ||
        word.length > 80 || /[\r\n\x00-\x1f]/.test(word))) {
    throw new TypeError('customWords must contain no more than 100 single-line terms of at most 80 characters');
  }
  if (typeof value.extraInstructions !== 'string' || value.extraInstructions.length > 1500 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value.extraInstructions)) {
    throw new TypeError('extraInstructions must be text of at most 1500 characters');
  }
  return {
    dialect: value.dialect,
    sensitivity: value.sensitivity,
    customWords: [...new Set(value.customWords.map((word) => word.trim()))],
    extraInstructions: value.extraInstructions,
    githubReplyMode: value.githubReplyMode
  };
}

export function buildInstructions(preferences = DEFAULT_PREFERENCES) {
  const prefs = normalizePreferences(preferences);
  const dialect = prefs.dialect === 'preserve'
    ? 'Retain the original regional spelling conventions.'
    : `Use ${prefs.dialect} spelling when correcting unmistakable misspellings; do not rewrite correctly spelled regional variants.`;
  const sensitivity = prefs.sensitivity === 'conservative'
    ? 'When a spelling correction is not obvious, retain the original.'
    : 'Correct common spelling errors as well as applying the specified formatting rules.';
  return [
    PROMPT, '',
    '## User preferences (apply only within the Spellcheck Only contract)',
    dialect, sensitivity,
    `Keep these user-defined words exactly as written: ${JSON.stringify(prefs.customWords)}.`,
    prefs.extraInstructions
      ? `Additional user preferences (honor the rules above and preserve protected text):\n${prefs.extraInstructions}`
      : '',
    'For this integration return the corrected text directly, without a Markdown code wrapper. ' +
      'Copy protected placeholders exactly and preserve their order, line breaks, and Markdown structure.'
  ].filter(Boolean).join('\n');
}

// Mask fragile spans before submitting the text to a model. A change in a
// marker's order or count fails closed rather than corrupting a URL or code.
const PROTECTED = `${CODE_OR_COMMENT}|${PROTECTED_LINK}|` +
  String.raw`^[ \t]*\[[^\]\n]+\]:|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?<![\w])@[a-z\d_-]+|\b\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}\b`;
export function maskProtectedText(text, preferences = DEFAULT_PREFERENCES) {
  const prefs = normalizePreferences(preferences);
  const words = prefs.customWords.filter((w) => w.length).sort((a, b) => b.length - a.length);
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const custom = words.length
    ? `|(?<![\\p{L}\\p{N}_])(?:${words.map(escape).join('|')})(?![\\p{L}\\p{N}_])`
    : '';
  const pattern = new RegExp(PROTECTED + custom, 'gimu');
  const kept = [];
  const masked = text.replace(pattern, (match, ...args) => {
    const suffix = args.at(-1).rawUrl ? /[.,!;:]+$/.exec(match)?.[0] || '' : '';
    const marker = `ZINKWELLTOKEN${String(kept.length).padStart(5, '0')}Z`;
    kept.push({ marker, match: suffix ? match.slice(0, -suffix.length) : match });
    return marker + suffix;
  });
  return {
    masked,
    restore(candidate) {
      if (typeof candidate !== 'string') return null;
      let output = candidate;
      const found = [...candidate.matchAll(/ZINKWELLTOKEN\d{5}Z/g)].map((m) => m[0]);
      if (found.length !== kept.length || found.some((marker, index) => marker !== kept[index].marker)) return null;
      for (const { marker, match } of kept) output = output.replace(marker, () => match);
      return output;
    }
  };
}

const linePrefixes = (text) => text.split('\n').map((line) => {
  const match = line.match(/^(\s*(?:(?:>\s*)+|#{1,6}\s+|[-+*]\s+|\d+[.)]\s+|\|))?/);
  return match?.[0] || '';
});

function preservesLayout(before, after) {
  const a = linePrefixes(before);
  const b = linePrefixes(after);
  return a.length === b.length && a.every((prefix, i) => prefix === b[i]);
}

const emojiPrefix = /^(\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*)(?:[ \t]+|$)/u;
const terminalPunctuation = /[.!?,;:…]+(?=["')\]_*]*[ \t\r\n]*$)/u;
const protectedSymbols = value => value.match(/[-–—_*/<>#|\[\]{}()\\]/g)?.join('') || '';
const numbers = value => JSON.stringify(value.match(/\d+(?:[./-]\d+)*/g));
const trailingSpaces = value => JSON.stringify(value.match(/[ \t\r]*(?=\n|$)/g));
const ambiguousAbbreviations = value => JSON.stringify(value.match(/\b(?:RN|PPL|BTW)\b/g));
const countWords = value => value.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || [];

// Compare lexical edits after masking. This is a conservative typo check, not
// a dictionary or semantic model; a doubtful rewrite falls back unchanged.
function closeSpelling(left, right) {
  if (left === right) return true;
  const budget = Math.max(left.length, right.length) < 4 ? 1 : 2;
  if (Math.abs(left.length - right.length) > budget || Math.max(left.length, right.length) > 64) return false;
  let older, previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    for (let j = 1; j <= right.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (left[i - 1] !== right[j - 1]));
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        current[j] = Math.min(current[j], older[j - 2] + 1);
      }
    }
    if (current.every(value => value > budget)) return false;
    older = previous;
    previous = current;
  }
  return previous[right.length] <= budget;
}

function preservesWording(before, after) {
  const source = countWords(before).map(word => word.toLowerCase());
  const edited = countWords(after).map(word => word.toLowerCase());
  let i = 0, j = 0;
  while (i < source.length && j < edited.length) {
    const left = source[i], right = edited[j];
    if (left === right) { i++; j++; continue; }
    if (source[i + 1] && left + source[i + 1] === right) { i += 2; j++; continue; }
    if (edited[j + 1] && right + edited[j + 1] === left) { i++; j += 2; continue; }
    if (!closeSpelling(left, right)) return false;
    i++; j++;
  }
  return i === source.length && j === edited.length;
}

function readCorrection(completion, supplied, prefix, restore, short) {
  if (typeof completion !== 'string') return { valid: false };
  const response = /^(`{3,}|~{3,})(?:text|markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/i.exec(completion)?.[2] ?? completion;
  const responsePrefix = linePrefixes(response)[0];
  const leadingEmoji = (short || !emojiPrefix.test(supplied.slice(prefix.length))) &&
    (emojiPrefix.exec(response) || emojiPrefix.exec(response.slice(responsePrefix.length)));
  const emojiIndex = leadingEmoji && response.startsWith(leadingEmoji[0]) ? 0 : responsePrefix.length;
  const candidate = leadingEmoji
    ? response.slice(0, emojiIndex) + response.slice(emojiIndex + leadingEmoji[0].length)
    : response;
  const valid = Boolean(candidate.trim()) && ambiguousAbbreviations(supplied) === ambiguousAbbreviations(candidate) &&
    preservesLayout(supplied, candidate) && protectedSymbols(supplied) === protectedSymbols(candidate) &&
    numbers(supplied) === numbers(candidate) && trailingSpaces(supplied) === trailingSpaces(candidate) &&
    preservesWording(supplied, candidate) &&
    restore(candidate) !== null;
  return { candidate, emoji: leadingEmoji?.[1], valid };
}

export async function spellcheckText(text, preferences = DEFAULT_PREFERENCES, complete, { standalone = true } = {}) {
  if (typeof text !== 'string' || text.length > MAX_INPUT_LENGTH) {
    throw new TypeError(`Text must be a string of at most ${MAX_INPUT_LENGTH} characters`);
  }
  if (typeof complete !== 'function') throw new TypeError('A completion provider is required');
  const prefs = normalizePreferences(preferences);
  if (!text.trim()) return { original: text, corrected: text, changed: false, rejected: false };
  const linked = formatLinks(text);
  const originalMask = maskProtectedText(linked, prefs);
  const words = countWords(originalMask.masked);
  const short = standalone && words.length > 0 && words.length <= 8 &&
    (words.some(word => !/^ZINKWELLTOKEN/.test(word)) || /^<?https?:\/\//i.test(linked.trimStart()));
  const formatted = originalMask.restore(formatProse(originalMask.masked));
  const { masked, restore } = maskProtectedText(formatted, prefs);
  const prefix = linePrefixes(masked)[0];
  const existingEmoji = short && emojiPrefix.exec(masked.slice(prefix.length));
  const supplied = existingEmoji ? prefix + masked.slice(prefix.length + existingEmoji[0].length) : masked;
  const instructions = buildInstructions(prefs);
  const request = rule => complete({ instructions: `${instructions}\n\n${rule}`, text: supplied });
  const completion = await request(short
    ? 'This is a short input. Return one professional, relevant emoji followed by the original text with minimal edits. Capitalize complete sentences after the emoji and keep each word in order.'
    : 'The short-input rule is disabled for this request. Do not add an emoji.');
  let correction = readCorrection(completion, supplied, prefix, restore, short);
  const firstEmoji = correction.emoji;
  if (short && !correction.valid) {
    const retry = await request('Return the complete text with minimal corrections. Keep all words in order. The application supplies the emoji separately.');
    correction = readCorrection(retry, supplied, prefix, restore, short);
  }
  let revised = formatProse(correction.valid ? correction.candidate : supplied);
  if (short) {
    let prose = revised.replace(terminalPunctuation, '').slice(prefix.length);
    if (/[.!?]+[ \t\r\n]*$/u.test(supplied) && !prefix.includes('#')) {
      prose = prose.replace(/^\p{Ll}/u, letter => letter.toUpperCase());
    }
    revised = prefix + (existingEmoji?.[1] || firstEmoji || correction.emoji || '📝') + ' ' + prose;
  }
  const corrected = restore(revised);
  return { original: text, corrected, changed: corrected !== text, rejected: !correction.valid && corrected === text };
}

// A model is optional: pass an alternative completion provider to spellcheckText
// in tests or an editor integration. For the hosted app, use the OpenAI API.
export async function openAIComplete({ instructions, text }, { env = process.env, fetchImpl = fetch } = {}) {
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY is not configured');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const response = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: env.OPENAI_MODEL || 'gpt-4.1-mini',
        temperature: 0,
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: text }
        ]
      })
    });
    if (!response.ok) throw new Error(`Model request failed (HTTP ${response.status})`);
    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('Model returned no text');
    return content;
  } finally {
    clearTimeout(timer);
  }
}
