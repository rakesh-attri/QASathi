import { useCallback, useEffect, useRef, useState } from 'react';
import './git.css';

/**
 * Git sharing for the open project: status, initialise, commit,
 * pull/push and the shared remote, over the git IPC channels (which
 * wrap @orgsaathi/test-management's git project flow). Every control
 * is disabled with the reason in its tooltip when its precondition
 * is missing — no project, no repository, no remote, nothing to
 * commit, or another git operation already running.
 */
export default function GitView({
  projectOpen,
  projectName,
  onStatusChange,
}: {
  projectOpen: boolean;
  projectName?: string;
  onStatusChange?: (status: GitStatusView | null) => void;
}) {
  const [status, setStatus] = useState<GitStatusView | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [commitMessage, setCommitMessage] = useState('');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [log, setLog] = useState<GitLogEntry[]>([]);
  const [logError, setLogError] = useState('');
  const statusCallback = useRef(onStatusChange);
  statusCallback.current = onStatusChange;

  const applyStatus = useCallback((next: GitStatusView | null) => {
    setStatus(next);
    statusCallback.current?.(next);
  }, []);

  const loadLog = useCallback(async (known: GitStatusView | null) => {
    if (!known?.isRepo || !known.head || !window.orgsaathi?.gitLog) {
      setLog([]);
      setLogError('');
      return;
    }
    const result = await window.orgsaathi.gitLog(10);
    if (result.ok) {
      setLog(result.value);
      setLogError('');
    } else {
      setLog([]);
      setLogError(result.error);
    }
  }, []);

  const refresh = useCallback(async (preserveError = false) => {
    if (!projectOpen) {
      applyStatus(null);
      setLoading(false);
      return;
    }
    if (!window.orgsaathi?.gitStatus) {
      setError('Git is unavailable in this build. Restart OrgSaathi, then try again.');
      setLoading(false);
      return;
    }
    setBusy('refresh');
    const result = await window.orgsaathi.gitStatus();
    setBusy('');
    setLoading(false);
    if (result.ok) {
      applyStatus(result.value);
      if (!preserveError) setError('');
      void loadLog(result.value);
    } else {
      applyStatus(null);
      setError(result.error);
    }
  }, [projectOpen, applyStatus, loadLog]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (
    action: string,
    call: () => Promise<IpcResult<{ status: GitStatusView } | GitStatusView>>,
    success: (value: never) => string,
  ) => {
    setBusy(action);
    setError('');
    setNotice('');
    const result = await call();
    setBusy('');
    if (result.ok) {
      const value = result.value as { status?: GitStatusView };
      const next = value.status ?? (result.value as GitStatusView);
      applyStatus(next);
      void loadLog(next);
      setNotice(success(result.value as never));
      return true;
    } else {
      setError(result.error);
      // The failure may have changed the repository (for example a
      // pull that fetched before refusing); re-read the real status.
      void refresh(true);
      return false;
    }
  };

  const noProject = 'Open or create a project first. Git sharing works on the open project folder.';
  const busyReason = busy ? 'A git operation is already in progress. Wait for it to finish.' : '';
  const notRepo = status !== null && !status.isRepo;
  const noRemote = status?.isRepo === true && !status.remoteUrl;
  const dirty = status?.isRepo === true && !status.clean;

  const initReason = !projectOpen
    ? noProject
    : busyReason || (status?.isRepo ? 'This project is already a git repository.' : 'Create a git repository in the project folder, with a .gitignore for credentials and run artifacts.');
  const commitReason = !projectOpen
    ? noProject
    : busyReason ||
      (notRepo || !status
        ? 'Initialise git sharing first, then commit your changes.'
        : status.clean
          ? 'Nothing to commit: the project has no changes since the last commit.'
          : !commitMessage.trim()
            ? 'Enter a commit message first, for example "Add lead conversion test".'
            : `Stage and commit ${status.changedFiles.length} changed file(s).`);
  const pullReason = !projectOpen
    ? noProject
    : busyReason ||
      (notRepo || !status
        ? 'Initialise git sharing and add a remote first, then pull.'
        : noRemote
          ? 'No remote is configured yet. Add the shared repository URL below, then pull.'
          : dirty
            ? 'Commit your uncommitted changes first, then pull, so nothing is overwritten.'
            : 'Pull the latest shared commits (fast-forward only).');
  const pushReason = !projectOpen
    ? noProject
    : busyReason ||
      (notRepo || !status
        ? 'Initialise git sharing and commit first, then push.'
        : noRemote
          ? 'No remote is configured yet. Add the shared repository URL below, then push.'
          : !status.head
            ? 'Commit your changes first, then push.'
            : dirty
              ? 'Push committed changes. Uncommitted changes stay on this machine until you commit them.'
              : 'Push committed changes to the shared repository.');
  const remoteReason = !projectOpen
    ? noProject
    : busyReason ||
      (notRepo || !status
        ? 'Initialise git sharing first, then add the shared repository as a remote.'
        : !remoteUrl.trim()
          ? 'Enter the shared repository URL first.'
          : status.remoteUrl
            ? 'Replace the origin remote with this URL.'
            : 'Save this as the origin remote for pull and push.');

  return (
    <main className="git-view" aria-label="Git sharing">
      <div className="git-head">
        <div>
          <h1>Git sharing</h1>
          <p>
            Share {projectName ? <strong>{projectName}</strong> : 'this project'} with your team
            through a git repository. Test files and shared state are committed; credentials and
            run artifacts stay out through .gitignore.
          </p>
        </div>
        <button
          className="btn secondary"
          disabled={!projectOpen || Boolean(busy)}
          title={!projectOpen ? noProject : busyReason || 'Re-read the repository status from disk'}
          onClick={() => void refresh()}
        >
          {busy === 'refresh' ? 'Refreshing…' : 'Refresh git status'}
        </button>
      </div>

      {error && <p className="git-error" role="alert">{error}</p>}
      {notice && <p className="git-notice" role="status">{notice}</p>}

      {!projectOpen ? (
        <section className="git-card git-empty">
          <h2>No project open</h2>
          <p>Open or create a project first. Git sharing works on the open project folder.</p>
        </section>
      ) : loading ? (
        <p className="git-muted">Reading git status…</p>
      ) : (
        <>
          <section className="git-card" aria-label="Repository status">
            <h2>Repository</h2>
            {status?.isRepo ? (
              <dl className="git-facts">
                <div><dt>Branch</dt><dd>{status.branch ?? 'Detached HEAD'}</dd></div>
                <div><dt>Latest commit</dt><dd>{status.head ?? 'No commits yet'}</dd></div>
                <div>
                  <dt>Working tree</dt>
                  <dd>{status.clean ? 'Clean — no uncommitted changes' : `${status.changedFiles.length} changed file(s)`}</dd>
                </div>
                {(status.ahead !== undefined || status.behind !== undefined) && (
                  <div>
                    <dt>Upstream</dt>
                    <dd>{status.ahead ?? 0} ahead · {status.behind ?? 0} behind</dd>
                  </div>
                )}
                <div><dt>Remote (origin)</dt><dd>{status.remoteUrl ?? 'Not configured'}</dd></div>
                <div><dt>Folder</dt><dd className="git-path">{status.dir}</dd></div>
              </dl>
            ) : (
              <>
                <p>
                  This project folder is not a git repository yet. Initialise sharing to start
                  versioning it, or clone a shared repository (guidance below) and open that
                  folder as the project instead.
                </p>
                <button
                  className="btn primary"
                  disabled={Boolean(busy) || status?.isRepo === true}
                  title={initReason}
                  onClick={() =>
                    void run('init', () => window.orgsaathi!.gitInit(), (value: GitInitResult) =>
                      value.created
                        ? `Git repository initialised on branch ${value.status.branch ?? 'main'}${value.gitignoreWritten ? ', with a .gitignore for credentials and run artifacts' : ''}. Commit your project files next.`
                        : 'This project is already a git repository.',
                    )
                  }
                >
                  {busy === 'init' ? 'Initialising…' : 'Initialise git sharing'}
                </button>
              </>
            )}
          </section>

          <section className="git-card" aria-label="Changed files">
            <h2>Changed files</h2>
            {!status?.isRepo ? (
              <p className="git-muted">Changed files appear here once the project is a git repository.</p>
            ) : status.changedFiles.length === 0 ? (
              <p className="git-muted">No changes. Everything is committed.</p>
            ) : (
              <ul className="git-changes">
                {status.changedFiles.map((file) => (
                  <li key={`${file.status}-${file.path}`}>
                    <span className="git-change-status">{file.status}</span>
                    <span>{file.path}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="git-commit-row">
              <input
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                placeholder="Commit message, for example Add lead conversion test"
                aria-label="Commit message"
                disabled={!projectOpen || Boolean(busy) || notRepo || status?.clean === true}
                title={
                  notRepo
                    ? 'Initialise git sharing first, then commit your changes.'
                    : status?.clean
                      ? 'Nothing to commit: the project has no changes since the last commit.'
                      : 'Describe this change for your team'
                }
              />
              <button
                className="btn primary"
                disabled={
                  !projectOpen || Boolean(busy) || notRepo || !status ||
                  status.clean || !commitMessage.trim()
                }
                title={commitReason}
                onClick={() =>
                  void run(
                    'commit',
                    () => window.orgsaathi!.gitCommit(commitMessage),
                    (value: GitCommitResult) =>
                      `Committed ${value.committedFiles.length} file(s) as ${value.commit}: ${value.summary}`,
                  ).then((ok) => { if (ok) setCommitMessage(''); })
                }
              >
                {busy === 'commit' ? 'Committing…' : 'Commit all changes'}
              </button>
            </div>
          </section>

          <section className="git-card" aria-label="Remote and sync">
            <h2>Shared repository</h2>
            {status?.remoteUrl ? (
              <p className="git-muted">
                Origin: <span className="git-path">{status.remoteUrl}</span>. Enter a different
                URL to replace it.
              </p>
            ) : (
              <p className="git-muted">
                No remote yet. Create an empty repository with your git host, then paste its clone
                URL here so Pull and Push have somewhere to go.
              </p>
            )}
            <div className="git-commit-row">
              <input
                value={remoteUrl}
                onChange={(e) => setRemoteUrl(e.target.value)}
                placeholder="https://github.com/your-team/tests.git"
                aria-label="Git remote URL"
                disabled={!projectOpen || Boolean(busy) || notRepo}
                title={notRepo ? 'Initialise git sharing first, then add the remote.' : 'Clone URL of the shared repository'}
              />
              <button
                className="btn secondary"
                disabled={!projectOpen || Boolean(busy) || notRepo || !status || !remoteUrl.trim()}
                title={remoteReason}
                onClick={() =>
                  void run(
                    'remote',
                    () => window.orgsaathi!.gitAddRemote(remoteUrl),
                    (value: GitStatusView) =>
                      `Remote saved: ${value.remoteUrl ?? remoteUrl.trim()}. You can pull and push now.`,
                  ).then((ok) => { if (ok) setRemoteUrl(''); })
                }
              >
                {busy === 'remote' ? 'Saving…' : status?.remoteUrl ? 'Replace remote' : 'Add remote'}
              </button>
            </div>
            <div className="git-sync-row">
              <button
                className="btn secondary"
                disabled={!projectOpen || Boolean(busy) || notRepo || !status || noRemote || dirty}
                title={pullReason}
                onClick={() =>
                  void run('pull', () => window.orgsaathi!.gitPull(), (value: GitSyncResult) =>
                    value.updated ? `Pulled: ${value.summary}` : `Already up to date. ${value.summary}`,
                  )
                }
              >
                {busy === 'pull' ? 'Pulling…' : 'Pull'}
              </button>
              <button
                className="btn primary"
                disabled={!projectOpen || Boolean(busy) || notRepo || noRemote || !status?.head}
                title={pushReason}
                onClick={() =>
                  void run('push', () => window.orgsaathi!.gitPush(), (value: GitSyncResult) =>
                    `Pushed branch ${value.status.branch ?? ''} to origin. ${value.summary}`,
                  )
                }
              >
                {busy === 'push' ? 'Pushing…' : 'Push'}
              </button>
            </div>
          </section>

          <section className="git-card" aria-label="Recent commits">
            <h2>Recent commits</h2>
            {!status?.isRepo ? (
              <p className="git-muted">Commit history appears here once the project is a git repository.</p>
            ) : !status.head ? (
              <p className="git-muted">No commits yet. Commit your project files above to start the history.</p>
            ) : logError ? (
              <p className="git-error" role="alert">{logError}</p>
            ) : log.length === 0 ? (
              <p className="git-muted">Reading commit history…</p>
            ) : (
              <ul className="git-changes">
                {log.map((entry) => (
                  <li key={entry.hash}>
                    <span className="git-change-status">{entry.hash}</span>
                    <span>
                      {entry.subject}{' '}
                      <span className="git-muted">
                        — {entry.author}, {new Date(entry.date).toLocaleString()}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="git-card" aria-label="Joining a shared project">
            <h2>Joining a shared project (clone)</h2>
            <ol className="git-steps">
              <li>Ask a teammate for the repository clone URL.</li>
              <li>
                In a terminal, run <code>git clone &lt;repository-url&gt;</code> in the folder
                where you keep projects.
              </li>
              <li>
                Back in OrgSaathi, close this project and use <strong>Open existing project…</strong>{' '}
                on the Projects home to open the cloned folder.
              </li>
              <li>Pull before you start work, and commit + push when you finish, so the team stays in sync.</li>
            </ol>
          </section>
        </>
      )}
    </main>
  );
}
