import { importEsmPackage } from './dynamic-import';

/**
 * In-app git for the open project: status, initialise sharing,
 * commit, pull, push, and adding the shared remote. All git work is
 * delegated to @orgsaathi/test-management's git project flow (the
 * /node entry), which wraps the git CLI and redacts credentials from
 * remote URLs. This service only scopes operations to the open
 * project folder and turns missing-project / missing-git /
 * missing-remote states into plain-language errors.
 */

export interface GitChangedFile {
  path: string;
  status: string;
}

export interface GitStatusView {
  isRepo: boolean;
  dir: string;
  branch?: string;
  head?: string;
  clean: boolean;
  changedFiles: GitChangedFile[];
  ahead?: number;
  behind?: number;
  /** Origin remote URL, credentials already redacted by the library. */
  remoteUrl?: string;
}

export interface GitInitResult {
  status: GitStatusView;
  created: boolean;
  gitignoreWritten: boolean;
}

export interface GitCommitResult {
  commit: string;
  summary: string;
  committedFiles: string[];
  status: GitStatusView;
}

export interface GitLogEntry {
  hash: string;
  subject: string;
  author: string;
  date: string;
}

export interface GitSyncResult {
  summary: string;
  /** Pull only: true when new commits arrived. */
  updated?: boolean;
  status: GitStatusView;
}

type GitRunner = (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>;

interface GitModule {
  gitProjectStatus(dir: string): Promise<GitStatusView>;
  initGitProject(dir: string): Promise<GitInitResult>;
  commitGitProject(
    dir: string,
    message: string,
  ): Promise<{ commit: string; summary: string; committedFiles: string[] }>;
  pullGitProject(
    dir: string,
  ): Promise<{ updated: boolean; summary: string; status: GitStatusView }>;
  pushGitProject(
    dir: string,
  ): Promise<{ summary: string; status: GitStatusView }>;
  gitProjectLog(dir: string, options?: { limit?: number }): Promise<GitLogEntry[]>;
  defaultGitRunner: GitRunner;
  redactGitRemoteUrl(url: string): string;
}

export interface GitServiceDeps {
  /** Open project root, or null when no project is open. */
  projectRoot: () => string | null;
  /** Injectable module loader for tests. */
  loadGit?: () => Promise<GitModule>;
}

const NO_PROJECT =
  'Open or create a project first. Git sharing works on the open project folder.';
const GIT_MISSING =
  'Git was not found on this machine. Install Git from git-scm.com, restart OrgSaathi, then try again.';

export class GitService {
  readonly #deps: GitServiceDeps;
  #modulePromise: Promise<GitModule> | null = null;

  constructor(deps: GitServiceDeps) {
    this.#deps = deps;
  }

  #root(): string {
    const root = this.#deps.projectRoot();
    if (!root) throw new Error(NO_PROJECT);
    return root;
  }

  #module(): Promise<GitModule> {
    this.#modulePromise ??= this.#deps.loadGit
      ? this.#deps.loadGit()
      : (importEsmPackage('@orgsaathi/test-management/node') as Promise<unknown> as Promise<GitModule>);
    return this.#modulePromise;
  }

  /**
   * The library reports a missing git binary as "not a repository"
   * from status, so probe `git --version` first and surface the real
   * reason instead of offering to initialise a repo that cannot work.
   */
  async #ready(): Promise<{ root: string; mod: GitModule }> {
    const root = this.#root();
    const mod = await this.#module();
    try {
      await mod.defaultGitRunner(['--version'], root);
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') throw new Error(GIT_MISSING);
      throw error;
    }
    return { root, mod };
  }

  async status(): Promise<GitStatusView> {
    const { root, mod } = await this.#ready();
    return mod.gitProjectStatus(root);
  }

  async init(): Promise<GitInitResult> {
    const { root, mod } = await this.#ready();
    return mod.initGitProject(root);
  }

  async commit(message: string): Promise<GitCommitResult> {
    if (!message?.trim()) {
      throw new Error('Enter a commit message first, for example "Add lead conversion test".');
    }
    const { root, mod } = await this.#ready();
    const result = await mod.commitGitProject(root, message.trim());
    return { ...result, status: await mod.gitProjectStatus(root) };
  }

  /** Recent commits, newest first; empty before the first commit. */
  async log(limit = 10): Promise<GitLogEntry[]> {
    const { root, mod } = await this.#ready();
    return mod.gitProjectLog(root, { limit });
  }

  async pull(): Promise<GitSyncResult> {
    const { root, mod } = await this.#ready();
    const result = await mod.pullGitProject(root);
    return { summary: result.summary, updated: result.updated, status: result.status };
  }

  async push(): Promise<GitSyncResult> {
    const { root, mod } = await this.#ready();
    const result = await mod.pushGitProject(root);
    return { summary: result.summary, status: result.status };
  }

  /**
   * Add (or replace) the `origin` remote so Pull/Push have somewhere
   * to go. The URL is validated before it reaches git: no whitespace,
   * no leading dash (which git would read as an option), and no
   * `transport::command` form (which git would execute on fetch/push).
   */
  async addRemote(url: string): Promise<GitStatusView> {
    const remote = url?.trim() ?? '';
    if (!remote) {
      throw new Error('Enter the shared repository URL first, for example https://github.com/your-team/tests.git.');
    }
    if (/\s/.test(remote) || remote.startsWith('-') || /^[a-z][a-z0-9+.-]*::/i.test(remote)) {
      throw new Error(`"${remote}" does not look like a git remote URL. Paste the repository clone URL with no spaces.`);
    }
    const { root, mod } = await this.#ready();
    const status = await mod.gitProjectStatus(root);
    if (!status.isRepo) {
      throw new Error('This project is not a git repository yet. Initialise git sharing first, then add the remote.');
    }
    const args = status.remoteUrl
      ? ['remote', 'set-url', 'origin', remote]
      : ['remote', 'add', 'origin', remote];
    try {
      await mod.defaultGitRunner(args, root);
    } catch (error) {
      const detail = (error as { stderr?: string }).stderr?.trim().split('\n')[0];
      throw new Error(
        `Could not save the remote ${mod.redactGitRemoteUrl(remote)}.` +
          (detail ? ` Git said: ${mod.redactGitRemoteUrl(detail)}` : ''),
      );
    }
    return mod.gitProjectStatus(root);
  }
}
