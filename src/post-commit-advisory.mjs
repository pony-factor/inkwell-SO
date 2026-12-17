import { open } from 'node:fs/promises';
import path from 'node:path';
import { changedLines, REVIEW_TITLE, reviewMarkdown } from './post-commit.mjs';

const markdown = /\.(md|mdx)$/i;
const maximumFiles = 50;
const maximumBlobBytes = 2 * 1024 * 1024;

export async function sweetiebotOwnsPostCommit(git) {
  try {
    return (await git('config', '--global', '--type=bool', '--get',
      'sweetiebot.post-commit-spellcheck')).trim() === 'true';
  } catch (error) {
    // An unreadable configuration is not permission to start a second owner.
    return error.code !== 1;
  }
}

async function claimCommit(git, sha) {
  const gitDir = (await git('rev-parse', '--path-format=absolute', '--git-common-dir')).trimEnd();
  if (!path.isAbsolute(gitDir)) return false;
  const file = path.join(gitDir, 'inkwell-advisory-' + sha);
  try {
    const claim = await open(file, 'wx', 0o600);
    await claim.close();
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

// Match the actual Sweetiebot reflog actions without treating checkouts,
// rebases, undo or unrelated update-ref calls as new commits.
export async function advisoryCommit(git) {
  const entry = (await git('reflog', '-1', '--format=%H%x00%gs', 'HEAD')).trimEnd();
  const [head, action] = entry.split('\0');
  if (!/^[a-f0-9]{40,64}$/.test(head) || typeof action !== 'string'
      || !(/^commit(?: \(initial\))?: /.test(action)
        || /^sweetiebot-background:[1-9A-HJ-NP-Za-km-z]{11}: /.test(action)
        || action === 'sweetiebot: finalize queued commit messages')) return null;
  const subject = (await git('show', '-s', '--format=%s', head)).trimEnd();
  if (!subject || subject === REVIEW_TITLE
      || /^(?:[A-Za-z][A-Za-z0-9_-]{0,14}_[1-9A-HJ-NP-Za-km-z]{11}|placeholder_[0-9a-f]{16}|💭 Generate local commit message \[(?:[1-9A-HJ-NP-Za-km-z]{11}|[0-9a-f]{16})\])$/.test(subject)) return null;
  const branch = (await git('symbolic-ref', '--quiet', 'HEAD').catch(() => '')).trim();
  return branch ? { head, branch } : null;
}

export async function stillCurrent(git, commit) {
  const head = (await git('rev-parse', '--verify', 'HEAD')).trim();
  const branch = (await git('symbolic-ref', '--quiet', 'HEAD').catch(() => '')).trim();
  return head === commit.head && branch === commit.branch;
}

export async function collectAdvisory({ git, expectedHead, enabled, configure, signal }) {
  const current = async (commit) => !signal.aborted && await enabled()
    && !await sweetiebotOwnsPostCommit(git) && await stillCurrent(git, commit) && !signal.aborted;
  if (!await enabled() || signal.aborted || await sweetiebotOwnsPostCommit(git)) return null;
  const commit = await advisoryCommit(git);
  if (!commit || commit.head !== expectedHead || !await current(commit)) return null;
  const names = (await git('diff-tree', '--root', '-r', '--no-renames', '--no-commit-id',
    '--name-only', '--diff-filter=AM', '-z', commit.head))
    .split('\0').filter((name) => markdown.test(name));
  if (!names.length || names.length > maximumFiles || !await claimCommit(git, commit.head)) return null;
  const { preferences, complete } = await configure(signal);
  const files = [];
  for (const file of names) {
    if (!await current(commit)) return null;
    const tree = await git('ls-tree', '-z', commit.head, '--', file);
    const [, blob] = /^100(?:644|755) blob ([a-f0-9]{40,64})\t/.exec(tree) ?? [];
    if (!blob) continue;
    const size = Number((await git('cat-file', '-s', blob)).trim());
    if (!Number.isSafeInteger(size) || size > maximumBlobBytes) continue;
    const original = await git('cat-file', 'blob', blob);
    if (original.includes('\0') || original.includes('\ufffd')) continue;
    const diff = await git('show', '--format=', '--unified=0', '--no-ext-diff',
      '--no-textconv', '--no-color', commit.head, '--', file);
    const corrections = await reviewMarkdown(file, original, changedLines(diff), preferences, async (input) => {
      signal.throwIfAborted();
      if (!await current(commit)) throw new Error('Commit changed');
      return complete(input);
    });
    if (corrections.length) files.push({ file, corrections });
  }
  return files.length && await current(commit) ? { commit, files } : null;
}
