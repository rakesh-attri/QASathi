import { execFile } from 'node:child_process';
import { access, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

/**
 * Git-based shared project flow: a team shares an OrgSaathi project
 * folder through a git repository. These helpers wrap the git CLI
 * (init / status / commit / pull / push) so the desktop app and CLI
 * can offer the flow without shelling out ad hoc. Remote URLs are
 * redacted before they appear in results or errors, because a remote
 * URL can embed a credential.
 */

export interface GitRunResult {
  stdout: string;
  stderr: string;
}

/** Injectable git runner for tests; default runs the real git CLI. */
export type GitRunner = (args: string[], cwd: string) => Promise<GitRunResult>;

export const defaultGitRunner: GitRunner = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const failure = error as Error & { stdout?: string; stderr?: string; code?: number | string };
        failure.stdout = stdout;
        failure.stderr = stderr;
        reject(failure);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });

/** Strip any embedded credential from a remote URL before showing it. */
export function redactGitRemoteUrl(url: string): string {
  return url.replace(/(\w+:\/\/)[^/@\s]+@/g, '$1***@');
}

function redact(text: string): string {
  return text.replace(/(\w+:\/\/)[^/@\s]+@/g, '$1***@');
}

export class GitProjectError extends Error {
  constructor(message: string) {
    super(redact(message));
    this.name = 'GitProjectError';
  }
}

async function git(
  runner: GitRunner,
  dir: string,
  args: string[],
  failureHint: string,
): Promise<GitRunResult> {
  try {
    return await runner(args, dir);
  } catch (error) {
    const e = error as { stderr?: string; stdout?: string; message?: string; code?: string };
    if (e.code === 'ENOENT') {
      throw new GitProjectError(
        'Git was not found on this machine. Install Git, then retry sharing the project.',
      );
    }
    const detail = (e.stderr || e.stdout || e.message || '').trim().split('\n').slice(0, 4).join('\n');
    throw new GitProjectError(`${failureHint}${detail ? `\n${detail}` : ''}`);
  }
}

export interface GitProjectStatus {
  isRepo: boolean;
  /** Project directory the status was read from. */
  dir: string;
  branch?: string;
  /** Short HEAD commit hash; absent before the first commit. */
  head?: string;
  clean: boolean;
  changedFiles: Array<{ path: string; status: string }>;
  /** Commits ahead/behind the upstream branch, when one is set. */
  ahead?: number;
  behind?: number;
  /** Origin remote URL, credentials redacted. */
  remoteUrl?: string;
}

export async function gitProjectStatus(
  dir: string,
  runner: GitRunner = defaultGitRunner,
): Promise<GitProjectStatus> {
  let inside: GitRunResult;
  try {
    inside = await runner(['rev-parse', '--is-inside-work-tree'], dir);
  } catch {
    return { isRepo: false, dir, clean: false, changedFiles: [] };
  }
  if (inside.stdout.trim() !== 'true') {
    return { isRepo: false, dir, clean: false, changedFiles: [] };
  }
  const status = await git(runner, dir, ['status', '--porcelain=v1', '--branch'], 'Could not read git status.');
  const lines = status.stdout.split('\n').filter(Boolean);
  const header = lines.find((l) => l.startsWith('## ')) ?? '';
  // Before the first commit git reports "## No commits yet on main";
  // the branch is the last word, not the first.
  const unbornMatch = /^## No commits yet on (\S+)$/.exec(header);
  const branchMatch = unbornMatch
    ? [header, unbornMatch[1], undefined, undefined, undefined]
    : /^## (\S+?)(?:\.\.\.(\S+))?(?: \[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?\])?$/.exec(header);
  const changedFiles = lines
    .filter((l) => !l.startsWith('## '))
    .map((l) => ({ status: l.slice(0, 2).trim() || 'modified', path: l.slice(3).trim() }));
  let head: string | undefined;
  try {
    head = (await runner(['rev-parse', '--short', 'HEAD'], dir)).stdout.trim() || undefined;
  } catch {
    head = undefined; // no commits yet
  }
  let remoteUrl: string | undefined;
  try {
    const raw = (await runner(['remote', 'get-url', 'origin'], dir)).stdout.trim();
    if (raw) remoteUrl = redactGitRemoteUrl(raw);
  } catch {
    remoteUrl = undefined;
  }
  return {
    isRepo: true,
    dir,
    ...(branchMatch?.[1] && branchMatch[1] !== 'HEAD' ? { branch: branchMatch[1] } : {}),
    ...(head ? { head } : {}),
    clean: changedFiles.length === 0,
    changedFiles,
    ...(branchMatch?.[3] ? { ahead: Number(branchMatch[3]) } : {}),
    ...(branchMatch?.[4] ? { behind: Number(branchMatch[4]) } : {}),
    ...(remoteUrl ? { remoteUrl } : {}),
  };
}

const DEFAULT_GITIGNORE = [
  '# OrgSaathi project: test files and shared state are committed;',
  '# credentials, run artifacts, and dependencies never are.',
  'node_modules/',
  '.env',
  '*.key',
  '*.pem',
  'orgsaathi-screenshots/',
  '.orgsaathi/runs/',
  '.orgsaathi/metadata-cache/',
  'screenshots/',
  'videos/',
  'release/',
  '',
].join('\n');

export interface InitGitProjectResult {
  status: GitProjectStatus;
  /** True when this call created the repository. */
  created: boolean;
  /** True when a .gitignore was written (never overwrites an existing one). */
  gitignoreWritten: boolean;
}

/**
 * Initialise a shared project repository in `dir` (idempotent: an
 * existing repository is left alone). Writes a .gitignore covering
 * credentials and run artifacts when none exists.
 */
export async function initGitProject(
  dir: string,
  options: { initialBranch?: string; runner?: GitRunner } = {},
): Promise<InitGitProjectResult> {
  const runner = options.runner ?? defaultGitRunner;
  const before = await gitProjectStatus(dir, runner);
  let created = false;
  if (!before.isRepo) {
    await git(
      runner,
      dir,
      ['init', '-b', options.initialBranch?.trim() || 'main'],
      `Could not initialise a git repository in ${dir}.`,
    );
    created = true;
  }
  let gitignoreWritten = false;
  try {
    await access(path.join(dir, '.gitignore'));
  } catch {
    await writeFile(path.join(dir, '.gitignore'), DEFAULT_GITIGNORE, 'utf8');
    gitignoreWritten = true;
  }
  return { status: await gitProjectStatus(dir, runner), created, gitignoreWritten };
}

export interface CommitGitProjectResult {
  /** Short commit hash. */
  commit: string;
  summary: string;
  committedFiles: string[];
}

/**
 * Stage (given paths, or everything) and commit. Throws readably
 * when there is nothing to commit or the message is empty, instead
 * of creating empty commits. Author identity comes from the user's
 * git config unless explicitly supplied.
 */
export async function commitGitProject(
  dir: string,
  message: string,
  options: {
    paths?: string[];
    author?: { name: string; email: string };
    runner?: GitRunner;
  } = {},
): Promise<CommitGitProjectResult> {
  const runner = options.runner ?? defaultGitRunner;
  if (!message?.trim()) {
    throw new GitProjectError('A commit message is required, for example "Add lead conversion test".');
  }
  const status = await gitProjectStatus(dir, runner);
  if (!status.isRepo) {
    throw new GitProjectError(
      `${dir} is not a git repository yet. Initialise sharing first, then commit.`,
    );
  }
  await git(
    runner,
    dir,
    ['add', ...(options.paths?.length ? ['--', ...options.paths] : ['-A'])],
    'Could not stage project files for commit.',
  );
  const staged = await git(runner, dir, ['diff', '--cached', '--name-only'], 'Could not inspect staged files.');
  const committedFiles = staged.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  if (committedFiles.length === 0) {
    throw new GitProjectError(
      'Nothing to commit: the project has no changes since the last commit.',
    );
  }
  const identity = options.author
    ? ['-c', `user.name=${options.author.name}`, '-c', `user.email=${options.author.email}`]
    : [];
  const result = await git(
    runner,
    dir,
    [...identity, 'commit', '-m', message.trim()],
    'Git commit failed. Check that git user.name and user.email are configured.',
  );
  const head = (await git(runner, dir, ['rev-parse', '--short', 'HEAD'], 'Committed, but could not read the new commit hash.')).stdout.trim();
  return {
    commit: head,
    summary: result.stdout.trim().split('\n')[0] ?? message.trim(),
    committedFiles,
  };
}

export interface PullGitProjectResult {
  /** True when new commits arrived. */
  updated: boolean;
  summary: string;
  status: GitProjectStatus;
}

/**
 * Pull with --ff-only: shared test projects should never silently
 * create merge commits. Divergence and conflicts surface as readable
 * errors telling the user to resolve in git, where the tooling is.
 */
export async function pullGitProject(
  dir: string,
  options: { remote?: string; branch?: string; runner?: GitRunner } = {},
): Promise<PullGitProjectResult> {
  const runner = options.runner ?? defaultGitRunner;
  const status = await gitProjectStatus(dir, runner);
  if (!status.isRepo) {
    throw new GitProjectError(`${dir} is not a git repository yet, so there is nothing to pull.`);
  }
  const remote = options.remote?.trim() || 'origin';
  const remotes = (await git(runner, dir, ['remote'], 'Could not list git remotes.')).stdout
    .split('\n').map((s) => s.trim()).filter(Boolean);
  if (!remotes.includes(remote)) {
    throw new GitProjectError(
      `No git remote named "${remote}" is configured for this project, so there is nowhere to pull from. ` +
        'Add the shared repository as a remote first (git remote add origin <url>).',
    );
  }
  if (!status.clean) {
    throw new GitProjectError(
      'The project has uncommitted changes, so pulling could overwrite work. ' +
        'Commit or stash them first, then pull.',
    );
  }
  const args = ['pull', '--ff-only', remote, ...(options.branch ? [options.branch] : [])];
  const result = await git(
    runner,
    dir,
    args,
    'Git pull failed. If the branches have diverged, resolve it in git (rebase or merge), then retry.',
  );
  const summary = result.stdout.trim().split('\n').filter(Boolean).at(-1) ?? 'Already up to date.';
  return {
    updated: !/already up to date/i.test(result.stdout),
    summary,
    status: await gitProjectStatus(dir, runner),
  };
}

export interface GitLogEntry {
  /** Short commit hash. */
  hash: string;
  subject: string;
  author: string;
  /** ISO author date. */
  date: string;
}

/**
 * Recent commits on the current branch, newest first. An unborn
 * branch (repository with no commits yet) returns an empty list —
 * that is a normal fresh-project state, not an error.
 */
export async function gitProjectLog(
  dir: string,
  options: { limit?: number; runner?: GitRunner } = {},
): Promise<GitLogEntry[]> {
  const runner = options.runner ?? defaultGitRunner;
  const status = await gitProjectStatus(dir, runner);
  if (!status.isRepo) {
    throw new GitProjectError(
      `${dir} is not a git repository yet. Initialise sharing first, then commit.`,
    );
  }
  if (!status.head) return [];
  const limit = Math.min(50, Math.max(1, Math.floor(options.limit ?? 10)));
  const sep = '\x1f';
  const result = await git(
    runner,
    dir,
    ['log', `-n${limit}`, `--pretty=format:%h${sep}%s${sep}%an${sep}%aI`],
    'Could not read the commit history.',
  );
  return result.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash = '', subject = '', author = '', date = ''] = line.split(sep);
      return { hash, subject, author, date };
    });
}

/** Push the current branch to the remote (sets upstream on first push). */
export async function pushGitProject(
  dir: string,
  options: { remote?: string; branch?: string; runner?: GitRunner } = {},
): Promise<{ summary: string; status: GitProjectStatus }> {
  const runner = options.runner ?? defaultGitRunner;
  const status = await gitProjectStatus(dir, runner);
  if (!status.isRepo) {
    throw new GitProjectError(`${dir} is not a git repository yet, so there is nothing to push.`);
  }
  const remote = options.remote?.trim() || 'origin';
  const remotes = (await git(runner, dir, ['remote'], 'Could not list git remotes.')).stdout
    .split('\n').map((s) => s.trim()).filter(Boolean);
  if (!remotes.includes(remote)) {
    throw new GitProjectError(
      `No git remote named "${remote}" is configured for this project, so there is nowhere to push to. ` +
        'Add the shared repository as a remote first (git remote add origin <url>).',
    );
  }
  const branch = options.branch ?? status.branch;
  const args = ['push', '-u', remote, ...(branch ? [branch] : ['HEAD'])];
  const result = await git(
    runner,
    dir,
    args,
    'Git push failed. If the remote has newer commits, pull first, then push again.',
  );
  const summary = (result.stderr || result.stdout).trim().split('\n').filter(Boolean).at(-1) ?? 'Pushed.';
  return { summary: redact(summary), status: await gitProjectStatus(dir, runner) };
}
