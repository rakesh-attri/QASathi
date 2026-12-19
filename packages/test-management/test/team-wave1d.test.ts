import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import {
  OrgGuardError,
  TestManagementService,
  assertPersonaAccess,
  auditEntriesToJsonl,
  buildPersonaQueries,
  checkOrgAllowed,
  coverageByObject,
  emptyState,
  isProductionOrg,
  parseAuditJsonl,
  parseCurrentUserAccess,
  passRateTrend,
  personaAssertSteps,
  requirePersonaAccess,
  validateOrgGuardPolicy,
  validatePersona,
  type AuditEntry,
  type Persona,
} from '../src/index.js';
import {
  AuditJsonlLog,
  commitGitProject,
  gitProjectStatus,
  initGitProject,
  pullGitProject,
  pushGitProject,
  redactGitRemoteUrl,
} from '../src/node.js';

const exec = promisify(execFile);

/* ---------------- admin guards ---------------- */

test('org guard: allow-list, wildcards, and readable denial', () => {
  const policy = { allowedOrgs: ['Sandbox', '*.sandbox.my.salesforce.com', '00Dxx0000001'] };
  assert.equal(checkOrgAllowed(policy, { name: 'sandbox' }).matchedBy, 'Sandbox');
  assert.equal(
    checkOrgAllowed(policy, { instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com' }).production,
    false,
  );
  assert.throws(
    () => checkOrgAllowed(policy, { name: 'Prod', instanceUrl: 'https://acme.my.salesforce.com' }),
    (e: Error) => e instanceof OrgGuardError && /not on this project's allowed-orgs list/.test(e.message),
  );
  assert.throws(() => checkOrgAllowed(policy, {}), /No org was identified/);
  // No allow-list: unrestricted except the production confirm.
  assert.equal(checkOrgAllowed({}, { name: 'Anything' }).allowed, true);
  assert.match(validateOrgGuardPolicy({ allowedOrgs: ['https://x.my.salesforce.com'] }).join(' '), /looks like a URL/);
  assert.throws(() => checkOrgAllowed({ allowedOrgs: [''] }, { name: 'X' }), OrgGuardError);
});

test('org guard: production needs the confirm flag', () => {
  const prod = { name: 'Production', instanceUrl: 'https://acme.my.salesforce.com' };
  assert.equal(isProductionOrg({}, prod), true);
  assert.equal(isProductionOrg({}, { instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com' }), false);
  assert.equal(isProductionOrg({}, { instanceUrl: 'https://test.salesforce.com' }), false);
  assert.equal(isProductionOrg({}, { name: 'Local' }), false);
  assert.throws(
    () => checkOrgAllowed({}, prod),
    (e: Error) => e instanceof OrgGuardError && e.code === 'production-confirm-required' && /production org/.test(e.message),
  );
  assert.equal(checkOrgAllowed({}, prod, { confirmProduction: true }).production, true);
  // Explicit flag and policy list beat host heuristics.
  assert.equal(isProductionOrg({}, { ...prod, isProduction: false }), false);
  assert.equal(
    isProductionOrg({ productionOrgs: ['QA'] }, { name: 'QA', instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com' }),
    true,
  );
  assert.equal(
    checkOrgAllowed({ requireConfirmForProduction: false }, prod).allowed,
    true,
  );
});

/* ---------------- persona ---------------- */

const persona: Persona = {
  id: 'sales-rep',
  name: 'Sales Rep',
  username: 'rep@example.com',
  profileName: 'Sales User',
  permissionSets: ['Lead_Management'],
  permissionSetGroups: ['Sales_Team'],
  forbiddenPermissionSets: ['System_Administrator'],
};

test('persona queries escape input and require an identity', () => {
  const queries = buildPersonaQueries({ username: "rep.o'brien@example.com" });
  assert.match(queries.userQuery, /Profile\.Name FROM User WHERE Username = 'rep\.o\\'brien@example\.com'/);
  assert.match(queries.assignmentsQuery, /FROM PermissionSetAssignment WHERE AssigneeId IN \(SELECT Id FROM User/);
  assert.match(buildPersonaQueries({ userId: '005xx' }).userQuery, /WHERE Id = '005xx'/);
  assert.throws(() => buildPersonaQueries({}), /needs the current username or user id/);
  assert.match(validatePersona({ id: 'x', name: 'X' }).join(' '), /at least one expectation/);
  assert.match(
    validatePersona({ ...persona, forbiddenPermissionSets: ['Lead_Management'] }).join(' '),
    /both required and forbidden/,
  );
});

test('persona assertion passes and fails with readable checks', () => {
  const actual = parseCurrentUserAccess(
    [{ Username: 'rep@example.com', IsActive: true, Profile: { Name: 'Sales User' } }],
    [
      { PermissionSet: { Name: 'Lead_Management' }, PermissionSetGroup: { DeveloperName: 'Sales_Team' } },
      { PermissionSet: { Name: 'X00eProfileOwned' }, PermissionSetGroup: null },
    ],
  );
  assert.equal(actual.profileName, 'Sales User');
  assert.deepEqual(actual.permissionSetGroups, ['Sales_Team']);
  const ok = requirePersonaAccess(persona, actual);
  assert.equal(ok.passed, true);
  assert.ok(ok.checks.every((c) => c.passed));

  const wrong = parseCurrentUserAccess(
    [{ Username: 'admin@example.com', IsActive: true, Profile: { Name: 'System Administrator' } }],
    [{ PermissionSet: { Name: 'System_Administrator' }, PermissionSetGroup: null }],
  );
  const failed = assertPersonaAccess(persona, wrong);
  assert.equal(failed.passed, false);
  assert.throws(() => requirePersonaAccess(persona, wrong), /Persona "Sales Rep" check failed/);
  assert.throws(() => requirePersonaAccess(persona, wrong), /must not be assigned/);

  const steps = personaAssertSteps(persona);
  assert.equal(steps.length, 2);
  assert.equal(steps[0]?.type, 'api.soql');
  assert.deepEqual(steps[0]?.assert, [{ field: 'Profile.Name', equals: 'Sales User' }]);
  assert.match(String(steps[1]?.query), /PermissionSetAssignment/);
});

/* ---------------- analytics ---------------- */

function analyticsState() {
  let n = 0;
  const svc = new TestManagementService(emptyState(), {
    now: () => new Date('2026-12-21T09:00:00.000Z'),
    nextId: (p) => `${p}-${++n}`,
  });
  const plan = svc.createPlan({ name: 'Regression' });
  svc.createSuite({
    planId: plan.id,
    name: 'Leads',
    tests: [
      { testId: 'lead-create', name: 'Create Lead', objectApiName: 'Lead' },
      { testId: 'lead-convert', name: 'Convert Lead', objectApiName: 'Lead' },
      { testId: 'acct-create', name: 'Create Account', objectApiName: 'Account' },
      { testId: 'misc', name: 'Misc check' },
    ],
  });
  const cycle = svc.createCycle({ planId: plan.id, name: 'Cycle 1' });
  const item = (testId: string) => svc.itemsForCycle(cycle.id).find((i) => i.testId === testId)!;
  svc.recordRun({ cycleItemId: item('lead-create').id, status: 'passed', startedAt: '2026-12-21T08:00:00.000Z' });
  svc.recordRun({ cycleItemId: item('lead-convert').id, status: 'failed', startedAt: '2026-12-21T08:05:00.000Z' });
  svc.recordRun({ cycleItemId: item('lead-convert').id, status: 'passed', startedAt: '2026-12-22T08:00:00.000Z' });
  svc.recordRun({ cycleItemId: item('acct-create').id, status: 'passed', startedAt: '2026-12-22T09:00:00.000Z' });
  // Fix finishedAt to the run day (recordRun stamps "now").
  svc.state.runs.forEach((run, i) => {
    run.finishedAt = ['2026-12-21T08:01:00.000Z', '2026-12-21T08:06:00.000Z', '2026-12-22T08:01:00.000Z', '2026-12-22T09:01:00.000Z'][i];
  });
  return { svc, plan };
}

test('pass-rate trend buckets by day and week, gaps omitted', () => {
  const { svc, plan } = analyticsState();
  const daily = passRateTrend(svc.state);
  assert.deepEqual(
    daily.map((b) => [b.bucketStart, b.total, b.passed, b.passRate]),
    [
      ['2026-12-21', 2, 1, 0.5],
      ['2026-12-22', 2, 2, 1],
    ],
  );
  const weekly = passRateTrend(svc.state, { bucket: 'week', planId: plan.id });
  assert.equal(weekly.length, 1);
  assert.equal(weekly[0]?.bucketStart, '2026-12-21', 'week starts Monday');
  assert.equal(weekly[0]?.passRate, 0.75);
  assert.deepEqual(passRateTrend(svc.state, { from: '2027-01-01' }), []);
  assert.deepEqual(passRateTrend(emptyState()), []);
});

test('coverage by object counts cases, execution, and current pass', () => {
  const { svc } = analyticsState();
  const coverage = coverageByObject(svc.state);
  const lead = coverage.find((c) => c.object === 'Lead')!;
  assert.deepEqual(
    [lead.testCases, lead.executedCases, lead.passingCases, lead.coverageRate, lead.passRate],
    [2, 2, 2, 1, 1],
    'latest run wins for lead-convert',
  );
  const unassigned = coverage.find((c) => c.object === 'Unassigned')!;
  assert.deepEqual([unassigned.testCases, unassigned.executedCases, unassigned.coverageRate], [1, 0, 0]);
  const resolved = coverageByObject(svc.state, {
    objectOf: (t) => (t.testId === 'misc' ? 'Contact' : undefined),
  });
  assert.ok(resolved.some((c) => c.object === 'Contact'));
});

/* ---------------- audit JSONL ---------------- */

const entry = (id: string, action = 'plan.created'): AuditEntry => ({
  id,
  at: '2026-12-19T10:00:00.000Z',
  actorId: 'u1',
  actorName: 'Ada',
  actorRole: 'admin',
  action,
  entityType: 'plan',
  entityId: 'plan-1',
});

test('audit JSONL round-trips and reports corrupt lines', async () => {
  const text = auditEntriesToJsonl([entry('a1'), entry('a2', 'cycle.created')]);
  const parsed = parseAuditJsonl(`${text}\nnot json\n{"id":"x"}\n`);
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(parsed.errors.map((e) => e.line), [4, 5]);

  const dir = await mkdtemp(path.join(tmpdir(), 'orgsaathi-audit-'));
  const log = new AuditJsonlLog(path.join(dir, 'audit.jsonl'));
  assert.deepEqual(await log.readAll(), [], 'missing file reads empty');
  await log.append(entry('a1'));
  await log.append([entry('a2', 'cycle.created'), entry('a3')]);
  assert.equal((await log.readAll()).length, 3);
  assert.deepEqual((await log.query({ action: 'cycle.created' })).map((e) => e.id), ['a2']);
  await assert.rejects(log.append({ ...entry('bad'), actorRole: 'root' as never }), /invalid audit entry/);
  assert.equal((await log.readAll()).length, 3, 'rejected append wrote nothing');

  await writeFile(log.path, `${await readFile(log.path, 'utf8')}garbage\n`, 'utf8');
  await assert.rejects(log.readAll(), /corrupt at line 4/);
});

/* ---------------- scheduler tick ---------------- */

test('scheduler tick creates due cycles once and collects notify failures', async () => {
  let clock = new Date(2026, 11, 21, 8, 0);
  const svc = new TestManagementService(emptyState(), { now: () => clock });
  const plan = svc.createPlan({ name: 'Regression' });
  svc.createSuite({ planId: plan.id, name: 'Leads', tests: [{ testId: 't1', name: 'Create lead' }] });
  svc.createSchedule({ planId: plan.id, name: 'Nightly', frequency: 'daily', time: '09:00' });

  const early = await svc.runSchedulerTick(clock);
  assert.deepEqual(early.createdCycles, []);

  clock = new Date(2026, 11, 21, 9, 5);
  const notified: string[] = [];
  const tick = await svc.runSchedulerTick(clock, (cycle) => {
    notified.push(cycle.id);
    throw new Error('receiver down');
  });
  assert.equal(tick.createdCycles.length, 1);
  assert.equal(notified.length, 1);
  assert.deepEqual(
    tick.notifications.map((n) => [n.ok, n.error]),
    [[false, 'receiver down']],
    'notify failure is reported, not thrown',
  );
  const again = await svc.runSchedulerTick(clock);
  assert.deepEqual(again.createdCycles, [], 'second tick at same time is a no-op');
});

/* ---------------- git shared project ---------------- */

test('git flow: init, commit, push, clone-side pull, guards', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'orgsaathi-git-'));
  const project = path.join(root, 'project');
  const remote = path.join(root, 'remote.git');
  const teammate = path.join(root, 'teammate');
  await exec('git', ['init', '--bare', '-b', 'main', remote]);
  await exec('mkdir', ['-p', project]);

  const notRepo = await gitProjectStatus(project);
  assert.equal(notRepo.isRepo, false);
  await assert.rejects(commitGitProject(project, 'x'), /not a git repository/);
  await assert.rejects(pullGitProject(project), /not a git repository/);

  const init = await initGitProject(project);
  assert.equal(init.created, true);
  assert.equal(init.gitignoreWritten, true);
  assert.match(await readFile(path.join(project, '.gitignore'), 'utf8'), /\*\.key/);
  const reinit = await initGitProject(project);
  assert.equal(reinit.created, false);
  assert.equal(reinit.gitignoreWritten, false);

  await writeFile(
    path.join(project, 'create-lead.testcase.json'),
    JSON.stringify({ formatVersion: 1, name: 'Create lead', steps: [] }),
  );
  const dirty = await gitProjectStatus(project);
  assert.equal(dirty.clean, false);
  assert.ok(dirty.changedFiles.some((f) => f.path === 'create-lead.testcase.json'));

  const author = { name: 'Ada Admin', email: 'ada@example.com' };
  const commit = await commitGitProject(project, 'Add lead test', { author });
  assert.ok(commit.commit.length >= 7);
  assert.ok(commit.committedFiles.includes('create-lead.testcase.json'));
  await assert.rejects(commitGitProject(project, 'again', { author }), /Nothing to commit/);
  await assert.rejects(commitGitProject(project, '  ', { author }), /commit message is required/);

  await assert.rejects(pushGitProject(project), /No git remote named "origin"/);
  await exec('git', ['-C', project, 'remote', 'add', 'origin', remote]);
  const pushed = await pushGitProject(project);
  assert.equal(pushed.status.ahead ?? 0, 0);
  assert.equal(pushed.status.remoteUrl, remote);

  // Teammate clones, adds a test, pushes; first project pulls it.
  await exec('git', ['clone', remote, teammate]);
  await writeFile(path.join(teammate, 'convert-lead.testcase.json'), '{"formatVersion":1}');
  await commitGitProject(teammate, 'Add convert test', { author });
  await pushGitProject(teammate);

  const pulled = await pullGitProject(project);
  assert.equal(pulled.updated, true);
  assert.match(await readFile(path.join(project, 'convert-lead.testcase.json'), 'utf8'), /formatVersion/);
  const secondPull = await pullGitProject(project);
  assert.equal(secondPull.updated, false);

  // Dirty tree blocks pull instead of overwriting work.
  await writeFile(path.join(project, 'create-lead.testcase.json'), '{"edited":true}');
  await assert.rejects(pullGitProject(project), /uncommitted changes/);
});

test('git remote URLs are redacted before display', () => {
  assert.equal(
    redactGitRemoteUrl('https://user:secret-token@github.com/acme/project.git'),
    'https://***@github.com/acme/project.git',
  );
  assert.equal(redactGitRemoteUrl('git@github.com:acme/project.git'), 'git@github.com:acme/project.git');
});
