import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PREFERENCES, normalizePreferences, maskProtectedText,
  buildInstructions, spellcheckText, MAX_INPUT_LENGTH
} from '../src/core.mjs';

test('defaults and per-user preferences are normalized', () => {
  assert.deepEqual(normalizePreferences(), DEFAULT_PREFERENCES);
  const prefs = normalizePreferences({ dialect: 'en-GB', customWords: ['Sweetiebot', 'Sweetiebot'] });
  assert.deepEqual(prefs.customWords, ['Sweetiebot']);
  assert.match(buildInstructions(prefs), /en-GB/);
  assert.throws(() => normalizePreferences({ dialect: 'invalid' }), /dialect/);
  assert.throws(() => normalizePreferences({ customWords: Array(101).fill('word') }), /customWords/);
  assert.throws(() => normalizePreferences({ extraInstructions: 'x'.repeat(1501) }), /extraInstructions/);
});

test('protects code, links, references and custom words', () => {
  const input = 'Pleese check `mispelled`, https://example.org/mispelled, @pony-bot and Sweetiebot.';
  const guard = maskProtectedText(input, { customWords: ['Sweetiebot'] });
  assert.ok(!guard.masked.includes('example.org'));
  assert.ok(!guard.masked.includes('Sweetiebot'));
  const output = guard.restore(guard.masked.replace('Pleese', 'Please'));
  assert.equal(output, 'Please check `mispelled`, https://example.org/mispelled, @pony-bot and Sweetiebot.');
});

test('rejects removed, altered or reordered protected markers', () => {
  const { masked, restore } = maskProtectedText('See `one` and `two`.');
  assert.equal(restore(masked.replace('ZINKWELLTOKEN00000Z', 'lost')), null);
  assert.equal(restore(masked.replace('00000', '00099')), null);
  assert.equal(restore(masked.replace('00000', 'XXXXX')), null);
});

test('spellchecks ordinary prose and preserves newline boundaries', async () => {
  const result = await spellcheckText('Pleese reveiw this.\n- Adn this.', {}, async ({text}) =>
    text.replace('Pleese', 'Please').replace('reveiw', 'review').replace('Adn', 'And'));
  assert.equal(result.corrected, '📝 Please review this.\n- And this');
  assert.equal(result.changed, true);
});

test('fails closed when a model changes list markup', async () => {
  const input = '- Pleese see the meeting notes from our Thursday planning session.';
  const result = await spellcheckText(input, {}, async () => 'Please see the meeting notes from our Thursday planning session.');
  assert.equal(result.corrected, input);
  assert.equal(result.rejected, true);
});

test('applies the short-input rule at eight words and preserves Markdown markers', async () => {
  const short = '- Review the notes and prepare the release checklist.';
  const corrected = await spellcheckText(short, {}, async ({ instructions, text }) => {
    assert.match(instructions, /This is a short input/);
    return `📋 ${text}`;
  });
  assert.equal(corrected.corrected, '- 📋 Review the notes and prepare the release checklist');
  assert.equal((await spellcheckText(corrected.corrected, {}, async ({ text }) => text)).corrected,
    corrected.corrected);
  const long = 'Review the notes and prepare the release checklist today.';
  assert.equal((await spellcheckText(long, {}, async ({ instructions, text }) => {
    assert.match(instructions, /short-input rule is disabled/);
    return `📋 ${text}`;
  })).corrected, long);
  let calls = 0;
  const retried = await spellcheckText('ship the documment.', {}, async ({ text }) =>
    ++calls === 1 ? '🚀' : text.replace('documment', 'document'));
  assert.equal(retried.corrected, '🚀 Ship the document');
});

test('cleans raw and Markdown links, repairs unfinished links and preserves code and link metadata', async () => {
  const input = [
    'See these links and related references for all of the details.',
    'Raw https://example.com/a/?shared=1&keep=%20&utm_campaign=pony#top.',
    'watch](https://www.youtube.com/watch?v=abc123&si=abc&list=xyz&t=20',
    'Live [stream](<https://youtube.com/live/def456/?si=xyz> "Title")',
    'Social https://x.com/pony/status/12?s=20&keep=yes and https://example.com/?s=55&si=7',
    'Short https://youtu.be/abc123/?si=xyz and [path](https://example.com/path_(a)/?shared=1)',
    'Sites [guide](../guide/?utm_medium=social) and www.example.com/docs/',
    'Sample ``echo `https://x.com/a?s=3` and ppl``.',
    '    echo https://x.com/indented/?s=keep',
    '```text',
    'https://youtu.be/abc123/?si=keep',
    '```'
  ].join('\n');
  const expected = [
    'See these links and related references for all of the details.',
    'Raw https://example.com/a?keep=%20#top.',
    '[watch](https://youtu.be/abc123?list=xyz&t=20)',
    'Live [stream](<https://youtu.be/def456> "Title")',
    'Social https://x.com/pony/status/12?keep=yes and https://example.com?s=55&si=7',
    'Short https://youtu.be/abc123 and [path](https://example.com/path_(a))',
    'Sites [guide](../guide) and www.example.com/docs',
    'Sample ``echo `https://x.com/a?s=3` and ppl``.',
    '    echo https://x.com/indented/?s=keep',
    '```text',
    'https://youtu.be/abc123/?si=keep',
    '```'
  ].join('\n');
  const corrected = await spellcheckText(input, {}, async ({ text }) => {
    assert.doesNotMatch(text, /https:\/\/|www\.example\.com/);
    return text;
  });
  assert.equal(corrected.corrected, expected);
});

test('applies prose formatting and accepts sentence punctuation while protecting dates and usernames', async () => {
  const input = 'btw, Ford v Jones 10 S 11 and P 7 (the ppl are here rn.) “*Hello*” --> @tehchives 9 Jan 2025';
  const result = await spellcheckText(input, {}, async ({ text }) => {
    assert.doesNotMatch(text, /tehchives|9 Jan 2025/);
    return text.replace('(the', '(The') + '.';
  });
  assert.equal(result.corrected,
    'By the way, Ford v. Jones 10 § 11 and ¶ 7 (The people are here right now.) "_Hello_" → @tehchives 9 Jan 2025.');
});

test('enforces length and leaves blank text unchanged', async () => {
  assert.equal((await spellcheckText('  ', {}, async () => { throw Error('unexpected'); })).changed, false);
  await assert.rejects(() => spellcheckText('x'.repeat(MAX_INPUT_LENGTH + 1), {}, async () => ''), /at most/);
});
