import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InMemoryStore,
  PermissionError,
  TestManagementService,
  emptyState,
  parseState,
  queryAuditLog,
  type Actor,
} from '../src/index.js';

const admin: Actor = { id: 'u-admin', name: 'Ada Admin', role: 'admin' };
const editor: Actor = { id: 'u-editor', name: 'Ed Editor', role: 'editor' };
const viewer: Actor = { id: 'u-viewer', name: 'Vi Viewer', role: 'viewer' };

function seeded(actor: Actor) {
  const svc = new TestManagementService(emptyState(), { actor });
  return svc;
}

test('viewer is denied plan, cycle and defect mutations with a clear error', () => {
  const svc = seeded(viewer);
  assert.throws(() => svc.createPlan({ name: 'Nope' }), PermissionError);
  assert.throws(() => svc.createPlan({ name: 'Nope' }), /Vi Viewer \(role: viewer\) cannot create test plans/);
  assert.throws(() => svc.createCycle({ planId: 'x', name: 'Nope' }), /Viewers are read-only/);
  assert.throws(() => svc.createDefect({ title: 'Nope' }), PermissionError);
  assert.equal(svc.state.plans.length, 0, 'denied mutations change nothing');
  assert.equal(svc.auditLog().length, 0, 'denied mutations are not audited as done');
});

test('editor can edit content but cannot manage the team', () => {
  const svc = seeded(editor);
  const plan = svc.createPlan({ name: 'Regression' });
  svc.setPlanStatus(plan.id, 'active');
  const cycle = svc.createCycle({ planId: plan.id, name: 'Cycle 1' });
  const defect = svc.createDefect({ title: 'Save button broken' });
  svc.setDefectStatus(defect.id, 'in-progress');
  assert.throws(() => svc.addMember({ id: 'u2', name: 'Two', role: 'viewer' }), /Only an admin/);
  assert.throws(() => svc.setMemberRole('u2', 'editor'), PermissionError);
  assert.equal(cycle.status, 'planned');
});

test('admin manages members; last admin cannot be demoted or removed', () => {
  const svc = seeded(admin);
  svc.addMember({ id: 'u-admin', name: 'Ada Admin', role: 'admin' });
  svc.addMember({ id: 'u-editor', name: 'Ed Editor', email: 'ed@example.com', role: 'editor' });
  assert.throws(() => svc.addMember({ id: 'u-editor', name: 'Dupe', role: 'viewer' }), /already exists/);
  assert.throws(() => svc.setMemberRole('u-admin', 'viewer'), /last admin/);
  assert.throws(() => svc.removeMember('u-admin'), /last admin/);
  svc.setMemberRole('u-editor', 'admin');
  svc.setMemberRole('u-admin', 'editor');
  assert.equal(svc.members().find((m) => m.id === 'u-admin')?.role, 'editor');
});

test('audit log records who/when/action and is queryable and persisted', async () => {
  let tick = 0;
  const store = new InMemoryStore();
  const svc = new TestManagementService(emptyState(), {
    actor: editor,
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  }, store);
  const plan = svc.createPlan({ name: 'Regression' });
  const suite = svc.createSuite({ planId: plan.id, name: 'Leads', tests: [{ testId: 't1', name: 'Create lead' }] });
  const cycle = svc.createCycle({ planId: plan.id, name: 'Cycle 1' });
  const item = svc.itemsForCycle(cycle.id)[0]!;
  svc.recordRun({ cycleItemId: item.id, status: 'failed', message: 'boom' });
  const defect = svc.createDefect({ title: 'Lead save fails', cycleItemId: item.id });
  svc.setDefectExternalRef(defect.id, { provider: 'jira', key: 'QA-1', url: 'https://example.atlassian.net/browse/QA-1' });
  assert.equal(svc.state.defects[0]?.externalRef?.key, 'QA-1');
  assert.equal(suite.name, 'Leads');

  const all = svc.auditLog();
  assert.ok(all.length >= 6);
  assert.ok(all.every((e) => e.actorId === 'u-editor' && e.actorName === 'Ed Editor' && e.at.startsWith('2026-01-01')));
  assert.deepEqual(
    svc.auditLog({ entityType: 'defect' }).map((e) => e.action),
    ['defect.created', 'defect.externalRefChanged'],
  );
  assert.equal(svc.auditLog({ action: 'run.recorded' }).length, 1);
  assert.equal(svc.auditLog({ limit: 2 }).length, 2);
  assert.equal(queryAuditLog(all, { actorId: 'nobody' }).length, 0);
  assert.throws(() => svc.auditLog({ limit: -1 }), /non-negative/);

  await svc.persist();
  const reopened = await TestManagementService.open(store, { actor: viewer });
  assert.equal(reopened.auditLog().length, all.length, 'audit log survives persistence');
  assert.equal(reopened.state.defects[0]?.externalRef?.key, 'QA-1');
});

test('pre-team state files load with empty members and audit log', () => {
  const legacy = { version: 1, plans: [], suites: [], cycles: [], items: [], defects: [], runs: [] };
  const state = parseState(legacy);
  assert.deepEqual(state.members, []);
  assert.deepEqual(state.auditLog, []);
  assert.throws(() => parseState({ ...legacy, auditLog: 'nope' }), /invalid auditLog/);
});

test('no actor keeps single-user behaviour and audits as local user', () => {
  const svc = new TestManagementService(emptyState());
  svc.createPlan({ name: 'Solo' });
  assert.equal(svc.auditLog()[0]?.actorName, 'Local user');
});
