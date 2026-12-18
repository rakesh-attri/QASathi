import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  InMemoryStore,
  TestManagementService,
  dashboard,
  demoState,
  emptyState,
  parseState,
} from '../src/index.js';
import { JsonFileStore } from '../src/node.js';

function makeService() {
  let n = 0;
  let tick = 0;
  return new TestManagementService(undefined, {
    now: () => new Date(Date.UTC(2026, 11, 18, 10, 0, tick++)),
    nextId: (prefix) => `${prefix}-${++n}`,
  });
}

function seedPlan(service: TestManagementService) {
  const plan = service.createPlan({ name: 'Sales Regression', environment: 'Sandbox' });
  const sales = service.createSuite({
    planId: plan.id,
    name: 'Sales',
    tests: [
      { testId: 'lead-convert', name: 'Create and Convert Lead' },
      { testId: 'quote-approval', name: 'Quote Approval Flow' },
    ],
  });
  service.createSuite({
    planId: plan.id,
    name: 'Lead Quality',
    parentSuiteId: sales.id,
    tests: [
      { testId: 'lead-convert', name: 'Create and Convert Lead' },
      { testId: 'lead-dedup', name: 'Duplicate Lead Check' },
    ],
  });
  return { plan, sales };
}

test('plan and suite CRUD with validation', () => {
  const service = makeService();
  assert.throws(() => service.createPlan({ name: '  ' }), /needs a name/);
  const { plan, sales } = seedPlan(service);
  assert.equal(plan.status, 'draft');
  service.setPlanStatus(plan.id, 'active');
  assert.equal(service.state.plans[0]?.status, 'active');
  assert.throws(() => service.createSuite({ planId: 'missing', name: 'X' }), /not found/);
  assert.throws(
    () => service.createSuite({ planId: plan.id, name: 'X', parentSuiteId: 'missing' }),
    /Parent suite/,
  );
  service.addTestToSuite(sales.id, { testId: 'lead-convert', name: 'Create and Convert Lead' });
  assert.equal(sales.tests.length, 2, 'duplicate test refs are ignored');
  const tree = service.suiteTree(plan.id);
  assert.equal(tree.length, 1);
  assert.equal(tree[0]?.children[0]?.suite.name, 'Lead Quality');
});

test('cycle seeds deduplicated items and tracks transitions', () => {
  const service = makeService();
  const { plan } = seedPlan(service);
  const cycle = service.createCycle({ planId: plan.id, name: 'Cycle 1' });
  const items = service.itemsForCycle(cycle.id);
  assert.equal(items.length, 3, 'lead-convert appears in two suites but seeds once');
  assert.ok(items.every((i) => i.status === 'not-run'));
  assert.equal(cycle.status, 'planned');

  const first = items[0]!;
  service.setItemStatus(first.id, 'running');
  assert.equal(cycle.status, 'in-progress', 'running an item starts the cycle');
  assert.ok(cycle.startedAt);
  assert.throws(() => service.completeCycle(cycle.id), /running items/);

  service.recordRun({ cycleItemId: first.id, status: 'passed', durationMs: 1000 });
  assert.equal(first.status, 'passed');
  assert.ok(first.lastRunId);
  service.completeCycle(cycle.id);
  assert.equal(cycle.status, 'completed');
  assert.throws(() => service.setItemStatus(items[1]!.id, 'passed'), /read-only/);
  assert.throws(
    () => service.recordRun({ cycleItemId: items[1]!.id, status: 'passed' }),
    /completed cycle/,
  );
  assert.throws(() => service.startCycle(cycle.id), /cannot be restarted/);
});

test('recordRun stores results and defects link back to items', () => {
  const service = makeService();
  const { plan } = seedPlan(service);
  const cycle = service.createCycle({ planId: plan.id, name: 'Cycle 1' });
  const item = service.itemsForCycle(cycle.id)[0]!;
  const run = service.recordRun({
    cycleItemId: item.id,
    status: 'failed',
    message: 'Expected Approved, found Pending.',
  });
  assert.equal(service.state.runs.length, 1);
  assert.equal(run.testId, item.testId);
  const defect = service.createDefect({ title: 'Approval stuck', cycleItemId: item.id });
  assert.equal(defect.testId, item.testId);
  assert.equal(defect.severity, 'major');
  service.setDefectStatus(defect.id, 'fixed');
  assert.equal(service.dashboard().openDefects, 0);
});

test('dashboard aggregation: pass rate, progress, defects', () => {
  const state = demoState();
  const summary = dashboard(state);
  assert.equal(summary.planCount, 1);
  assert.equal(summary.activePlanCount, 1);
  assert.equal(summary.totalItems, 6);
  assert.equal(summary.passedItems, 2);
  assert.equal(summary.failedItems, 1);
  assert.equal(summary.blockedItems, 1);
  assert.equal(summary.executedItems, 4);
  assert.equal(summary.passRate, 0.5);
  assert.equal(summary.openDefects, 2);
  assert.equal(summary.defectsBySeverity.major, 1);
  assert.equal(summary.defectsByStatus['in-progress'], 1);
  assert.equal(summary.cycles[0]?.progress, 4 / 6);

  const empty = dashboard(emptyState());
  assert.equal(empty.passRate, 0);
  assert.equal(empty.totalItems, 0);
});

test('in-memory and JSON file stores round-trip', async () => {
  const service = makeService();
  seedPlan(service);

  const memory = new InMemoryStore();
  await memory.save(service.state);
  assert.deepEqual(await memory.load(), service.state);

  const dir = await mkdtemp(path.join(tmpdir(), 'orgsaathi-tm-'));
  const file = path.join(dir, 'nested', 'test-management.json');
  const json = new JsonFileStore(file);
  assert.deepEqual(await json.load(), emptyState(), 'missing file loads empty');
  await json.save(service.state);
  assert.deepEqual(await json.load(), service.state);
  assert.match(await readFile(file, 'utf8'), /Sales Regression/);

  await writeFile(file, '{"version": 99}', 'utf8');
  await assert.rejects(() => json.load(), /Unsupported/);
  assert.throws(() => parseState(null), /not an object/);
  assert.throws(() => parseState({ version: 1, plans: [] }), /missing its suites/);
});

test('service persists through its store', async () => {
  const store = new InMemoryStore();
  const service = await TestManagementService.open(store);
  service.createPlan({ name: 'Persisted Plan' });
  await service.persist();
  const reopened = await TestManagementService.open(store);
  assert.equal(reopened.state.plans[0]?.name, 'Persisted Plan');
});
