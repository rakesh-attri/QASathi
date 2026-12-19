'use strict';

/**
 * Git sharing service: real git repositories in temp folders (local
 * bare remote for push/pull, no network), plus the meaningful-error
 * states the Git view depends on: no project, git missing, no repo,
 * no remote, empty commit message, bad remote URL.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { GitService } = require('../dist-electron/services/git-service.js');

function tempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-git-'));
  fs.writeFileSync(path.join(dir, 'lead.testcase.json'), '{"name":"Lead"}\n');
  return dir;
}

function gitAvailable() {
  try {
    execFileSync('git', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}
const skip = gitAvailable() ? false : 'git CLI not available';

test('no project open is a plain-language error', async () => {
  const service = new GitService({ projectRoot: () => null });
  await assert.rejects(() => service.status(), /Open or create a project first/);
  await assert.rejects(() => service.commit('x'), /Open or create a project first/);
});

test('missing git binary is reported, not masked as "not a repository"', async () => {
  const dir = tempProject();
  const missing = Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
  const service = new GitService({
    projectRoot: () => dir,
    loadGit: async () => ({
      defaultGitRunner: async () => { throw missing; },
      gitProjectStatus: async () => ({ isRepo: false, dir, clean: false, changedFiles: [] }),
    }),
  });
  await assert.rejects(() => service.status(), /Git was not found on this machine/);
});

test('empty commit message and bad remote URLs are rejected readably', { skip }, async () => {
  const dir = tempProject();
  const service = new GitService({ projectRoot: () => dir });
  await assert.rejects(() => service.commit('  '), /Enter a commit message first/);
  await assert.rejects(() => service.addRemote(''), /Enter the shared repository URL first/);
  await assert.rejects(() => service.addRemote('https://example.com/a b.git'), /does not look like a git remote URL/);
  await assert.rejects(() => service.addRemote('--upload-pack=touch'), /does not look like a git remote URL/);
  await assert.rejects(() => service.addRemote('ext::sh -c touch-pwned'), /does not look like a git remote URL/);
  await assert.rejects(() => service.addRemote('https://example.com/tests.git'), /not a git repository yet/);
});

test('init, commit, add remote, push and pull against a local bare remote', { skip }, async () => {
  const dir = tempProject();
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-git-remote-'));
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'pipe' });
  const service = new GitService({ projectRoot: () => dir });

  const before = await service.status();
  assert.equal(before.isRepo, false);

  await assert.rejects(() => service.log(), /not a git repository yet/);

  const init = await service.init();
  assert.deepEqual(await service.log(), [], 'no commits yet: empty log, not an error');
  assert.equal(init.created, true);
  assert.equal(init.gitignoreWritten, true);
  assert.equal(init.status.isRepo, true);
  assert.equal(init.status.branch, 'main');
  assert.ok(init.status.changedFiles.some((f) => f.path === 'lead.testcase.json'));

  // Push/pull before a remote exists: meaningful no-remote errors.
  await assert.rejects(() => service.push(), /No git remote named "origin"/);
  await assert.rejects(() => service.pull(), /No git remote named "origin"/);

  // Commit needs a git identity; set a repo-local one like a user would.
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Smoke Tester']);
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'smoke@example.com']);
  const committed = await service.commit('Add lead test');
  assert.ok(committed.commit);
  assert.ok(committed.committedFiles.includes('lead.testcase.json'));
  assert.equal(committed.status.clean, true);
  assert.equal(committed.status.head, committed.commit);

  await assert.rejects(() => service.commit('Again'), /Nothing to commit/);

  const log = await service.log();
  assert.equal(log.length, 1);
  assert.equal(log[0].hash, committed.commit);
  assert.equal(log[0].subject, 'Add lead test');
  assert.equal(log[0].author, 'Smoke Tester');
  assert.ok(!Number.isNaN(Date.parse(log[0].date)), 'log date parses');

  const withRemote = await service.addRemote(bare);
  assert.equal(withRemote.remoteUrl, bare);

  const pushed = await service.push();
  assert.equal(pushed.status.branch, 'main');
  const remoteHead = execFileSync('git', ['-C', bare, 'rev-parse', '--short', 'main'], {
    encoding: 'utf8',
  }).trim();
  assert.equal(remoteHead, committed.commit);

  const pulled = await service.pull();
  assert.equal(pulled.updated, false);
  assert.match(pulled.summary, /up to date/i);

  // Dirty tree: pull refuses with guidance instead of overwriting.
  fs.writeFileSync(path.join(dir, 'lead.testcase.json'), '{"name":"Lead v2"}\n');
  const dirty = await service.status();
  assert.equal(dirty.clean, false);
  assert.deepEqual(dirty.changedFiles.map((f) => f.path), ['lead.testcase.json']);
  await assert.rejects(() => service.pull(), /uncommitted changes/);
});
