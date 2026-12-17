const byId = (id) => document.getElementById(id);
const ids = ['dialect', 'sensitivity', 'customWords', 'extraInstructions', 'githubReplyMode'];
let authenticated = false;
let active;
let review;
const message = (text, error = false) => {
  const notice = byId('notice');
  notice.textContent = text;
  notice.classList.toggle('error', error);
};
const request = async (path, options = {}) => {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json', 'X-Inkwell-Request': '1' },
    credentials: 'same-origin', ...options
  });
  const body = response.status === 204 ? {} : await response.json();
  if (!response.ok) throw Error(body.error || `HTTP ${response.status}`);
  return body;
};
function requireLogin(enabled) {
  authenticated = enabled;
  refreshReviewControls();
  byId('save').disabled = !enabled;
  for (const id of ids) byId(id).disabled = !enabled;
}
async function init() {
  try {
    const me = await request('/api/me');
    byId('account').textContent = me.signedIn ? me.login : 'Not signed in';
    byId('login').hidden = me.local || me.signedIn;
    byId('logout').hidden = me.local || !me.signedIn;
    byId('provider').textContent = me.provider === 'ollama'
      ? 'Model: Ollama on the server’s loopback interface.'
      : me.provider === 'openai' ? 'Model: OpenAI. Text is sent when you start a check.'
        : 'Text is sent to the server’s configured model when you start a check.';
    if (!me.signedIn) { message('Sign in with GitHub to save your preferences and proofread.', true); return; }
    const prefs = await request('/api/preferences');
    byId('dialect').value = prefs.dialect;
    byId('sensitivity').value = prefs.sensitivity;
    byId('customWords').value = prefs.customWords.join('\n');
    byId('extraInstructions').value = prefs.extraInstructions;
    byId('githubReplyMode').value = prefs.githubReplyMode;
    requireLogin(true);
    message(me.local ? 'Local mode · preferences stay on this machine.' : 'Your settings are ready.');
  } catch (error) { requireLogin(false); message(error.message, true); }
}
function refreshReviewControls() {
  const input = byId('input').value;
  byId('check').disabled = !authenticated || Boolean(active) || !input.trim();
  byId('cancel').hidden = !active;
  byId('copy').disabled = !review || review.original !== input;
  byId('apply').disabled = byId('copy').disabled || !review?.changed;
}
function clearReview(status = '') {
  review = undefined;
  byId('output').value = '';
  byId('result').textContent = status;
  refreshReviewControls();
}
function cancelReview(status) {
  const current = active;
  active = undefined;
  current?.abort();
  clearReview(status);
}
byId('input').addEventListener('input', () => {
  byId('count').textContent = `${byId('input').value.length.toLocaleString()} / 12,000`;
  if (active) cancelReview('Text changed. Run a new check.');
  else clearReview();
});
byId('cancel').addEventListener('click', () => {
  if (active) cancelReview('Stopped waiting for the result.');
});
byId('apply').addEventListener('click', () => {
  if (!review?.changed || review.original !== byId('input').value) return;
  byId('input').value = review.corrected;
  byId('input').dispatchEvent(new Event('input'));
  byId('result').textContent = 'Result used in the editor.';
  byId('input').focus();
});
byId('save').addEventListener('click', async () => {
  if (!authenticated) return;
  const prefs = {
    dialect: byId('dialect').value,
    sensitivity: byId('sensitivity').value,
    customWords: byId('customWords').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean),
    extraInstructions: byId('extraInstructions').value,
    githubReplyMode: byId('githubReplyMode').value
  };
  try {
    await request('/api/preferences', { method: 'POST', body: JSON.stringify(prefs) });
    message('Preferences saved. GitHub comments from your account will use them too.');
  } catch (error) { message(error.message, true); }
});
byId('check').addEventListener('click', async () => {
  const original = byId('input').value;
  if (!authenticated || active || !original.trim()) return;
  const controller = new AbortController();
  active = controller;
  clearReview('Checking…');
  try {
    const response = await request('/api/spellcheck', {
      method: 'POST', signal: controller.signal, body: JSON.stringify({ text: original })
    });
    if (active !== controller || original !== byId('input').value) return;
    review = { ...response, original };
    byId('output').value = response.corrected;
    byId('result').textContent = response.rejected
      ? 'Protected formatting changed; original returned safely.'
      : response.changed ? 'Corrections ready.' : 'No changes needed.';
    message('Complete.');
  } catch (error) {
    if (active === controller) { clearReview(); message(error.message, true); }
  } finally {
    if (active === controller) { active = undefined; refreshReviewControls(); }
  }
});
byId('copy').addEventListener('click', async () => {
  if (!review || review.original !== byId('input').value) return;
  const current = review;
  try {
    await navigator.clipboard.writeText(current.corrected);
    if (review === current) byId('result').textContent = 'Copied!';
  }
  catch { message('Clipboard permission was denied.', true); }
});
byId('logout').addEventListener('click', async () => {
  try { await request('/logout', { method: 'POST' }); location.reload(); }
  catch (error) { message(error.message, true); }
});
init();
