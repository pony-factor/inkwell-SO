// Match code and comments before URLs so link cleanup never changes examples.
export const CODE_OR_COMMENT = [
  /^[ \t]*(?<delimiter>`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\k<delimiter>[`~]*[ \t]*(?=\r?$)|(?![\s\S]))/m.source,
  /^(?: {4}|\t)[^\r\n]*/m.source,
  /(?<!`)(?<ticks>`+)(?!`)[^\n]*?(?<!`)\k<ticks>(?!`)/u.source,
  /<!--(?:[\s\S]*?-->|[\s\S]*$)/u.source
].join('|');
const HTML_TAG = /<\/?[a-z][\w:-]*(?=\s|\/?>)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^'"<>\r\n])*>/i.source;
const URL_BODY = /(?:\([^()\s<>]*\)|[^\s<>()"`])+/u.source;
const URL_TEXT = String.raw`(?:https?:\/\/|www\.|(?=(?:youtube\.com|youtu\.be|x\.com|twitter\.com)\/))${URL_BODY}`;
const LINK = String.raw`(?<label>!?\[[^\[\]\r\n]+\]|(?<![\w\][\\])(?<word>[\p{L}\p{N}_-]+)\])\((?<angle><)?(?<destination>${URL_TEXT}|\.{0,2}\/(?:${URL_BODY})?)`;
// An angle-bracket destination can also carry a Markdown title.
const DESTINATION_END = /(?<closeAngle>>)?(?<title>[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^()\r\n]*\)))?(?<close>\))?/u.source;
const LINKS = new RegExp(
  `${CODE_OR_COMMENT}|${HTML_TAG}|${LINK}${DESTINATION_END}|(?<![\\w/@.])(?<raw>${URL_TEXT})`,
  'gimu'
);

export const PROTECTED_LINK = String.raw`${HTML_TAG}|\]\((?:[^\n()]|\([^()\n]*\))*\)|(?<rawUrl>${URL_TEXT})`;
const tracking = new Set(['shared', 'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid']);

function cleanUrl(value) {
  const scheme = /^https?:\/\//i.test(value);
  const relative = /^(?:\.{1,2}\/|\/(?!\/))/.test(value);
  let parsed;
  try { parsed = relative ? new URL(value, 'https://example.invalid') : new URL(scheme ? value : `https://${value}`); }
  catch { return value; }
  const host = parsed.hostname.toLowerCase().replace(/^(?:www|m)\./, '');
  const youtube = host === 'youtube.com' || host === 'youtu.be';
  const x = host === 'x.com' || host === 'twitter.com';
  const [, base, query = '', fragment = ''] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/u.exec(value);
  const video = host === 'youtube.com' && (parsed.pathname === '/watch'
    ? parsed.searchParams.get('v') : /^\/live\/([^/]+)\/?$/.exec(parsed.pathname)?.[1]);
  const shorten = Boolean(video && /^[A-Za-z0-9_-]+$/.test(video));
  const kept = query.split('&').filter(part => {
    const key = new URLSearchParams(part).keys().next().value?.toLowerCase();
    return key && !key.startsWith('utm_') && !tracking.has(key) &&
      !(youtube && key === 'si') && !(x && key === 's') && !(shorten && key === 'v');
  });
  const path = shorten ? `https://youtu.be/${video}` : (base.replace(/\/+$/, '') || base);
  return path + (kept.length ? '?' + kept.join('&') : '') + fragment;
}

export function formatLinks(text) {
  return text.replace(LINKS, (match, ...args) => {
    const { label, word, angle, destination, closeAngle, title, close, raw } = args.at(-1);
    if (raw) {
      const suffix = /[.,!;:]+$/.exec(raw)?.[0] || '';
      return cleanUrl(suffix ? raw.slice(0, -suffix.length) : raw) + suffix;
    }
    if (!destination) return match;
    // A period after an unterminated link belongs to the surrounding sentence.
    const suffix = !close && !angle && !title ? /[.,!;:]+$/.exec(destination)?.[0] || '' : '';
    const url = cleanUrl(suffix ? destination.slice(0, -suffix.length) : destination);
    return `${word ? '[' + label : label}(${angle || ''}${url}${angle || closeAngle ? '>' : ''}${title || ''})${suffix}`;
  });
}

const shorthand = { rn: 'right now', ppl: 'people', btw: 'by the way' };

export function formatProse(text) {
  return text
    .replace(/[“”]/gu, '"')
    .replace(/[‘’]/gu, "'")
    .replace(/-->/g, '→')
    .replace(/(?<=\S[ \t]+)S(?=[ \t]+\d)/g, '§')
    .replace(/(?<!\S)P(?=[ \t]+\d)/g, '¶')
    .replace(/\b(\p{Lu}[\p{L}\p{M}.]+[ \t]+)v(?=[ \t]+\p{Lu}[\p{L}\p{M}.]+\b)/gu, '$1v.')
    .replace(/(?<![\p{L}\p{N}_/@.-])(?:rn|ppl|btw)(?![\p{L}\p{N}_/@-]|\.[\p{L}\p{N}])/giu, (word, index, input) => {
      if (word === word.toUpperCase()) return word; // RN and PPL can be credentials or technical abbreviations.
      const expanded = shorthand[word.toLowerCase()];
      const startsSentence = !input.slice(0, index).trim() || /[.!?]\s+$/.test(input.slice(0, index));
      return startsSentence || /^[A-Z]/.test(word) ? expanded[0].toUpperCase() + expanded.slice(1) : expanded;
    })
    .replace(/(?<![\\*])\*\*\*(?![\s*])([^*\n]*?[^*\s])\*\*\*(?!\*)/gu, '**_$1_**')
    .replace(/(?<![\\*\p{L}\p{N}])\*(?![\s*])([^*\n]*?[^*\s])\*(?![*\p{L}\p{N}])/gu, '_$1_');
}
