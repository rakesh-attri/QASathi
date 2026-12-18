import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TestManagementService,
  dashboardToCsv,
  nextRunAt,
  parseState,
} from '../src/index.js';

function seeded(now: () => Date) {
  let n = 0;
  const svc = new TestManagementService(undefined, { now, nextId: (p) => `${p}-${++n}` });
  const plan = svc.createPlan({ name: 'Regression' });
  svc.createSuite({
    planId: plan.id, name: 'Leads',
    tests: [
      { testId: 'lead-create', name: 'Create Lead', path: 'leads/create.testcase.json' },
      { testId: 'lead-convert', name: 'Convert Lead' },
    ],
  });
  return { svc, plan };
}

test('nextRunAt daily and weekly', () => {
  const mon9 = new Date(2026, 11, 21, 9, 0); // Monday
  assert.equal(nextRunAt({ frequency: 'daily', time: '10:30' }, mon9).getDate(), 21);
  assert.equal(nextRunAt({ frequency: 'daily', time: '08:00' }, mon9).getDate(), 22);
  const fri = nextRunAt({ frequency: 'weekly', time: '09:00', weekday: 5 }, mon9);
  assert.equal(fri.getDay(), 5);
  assert.equal(fri.getDate(), 25);
  // Same weekday, time already passed -> next week.
  const nextMon = nextRunAt({ frequency: 'weekly', time: '08:00', weekday: 1 }, mon9);
  assert.equal(nextMon.getDate(), 28);
  assert.throws(() => nextRunAt({ frequency: 'daily', time: '25:00' }, mon9), /HH:MM/);
  assert.throws(() => nextRunAt({ frequency: 'weekly', time: '09:00' }, mon9), /weekday/);
});

test('due schedule auto-creates a cycle and advances', () => {
  let clock = new Date(2026, 11, 21, 8, 0);
  const { svc, plan } = seeded(() => clock);
  const schedule = svc.createSchedule({
    planId: plan.id, name: 'Nightly regression', frequency: 'daily', time: '09:00',
  });
  assert.equal(svc.dueSchedules(clock).length, 0);
  assert.deepEqual(svc.runDueSchedules(clock), []);

  clock = new Date(2026, 11, 21, 9, 5);
  const created = svc.runDueSchedules(clock);
  assert.equal(created.length, 1);
  assert.match(created[0].name, /Nightly regression 2026-12-21/);
  assert.equal(created[0].scheduleId, schedule.id);
  assert.equal(svc.itemsForCycle(created[0].id).length, 2);
  assert.equal(schedule.lastRunAt, clock.toISOString());
  assert.ok(new Date(schedule.nextRunAt!) > clock);
  // Not due again at the same tick.
  assert.deepEqual(svc.runDueSchedules(clock), []);

  svc.setScheduleEnabled(schedule.id, false);
  clock = new Date(2026, 11, 23, 10, 0);
  assert.deepEqual(svc.runDueSchedules(clock), []);
});

test('recordRunForTest auto-links runs into cycle items', () => {
  const { svc, plan } = seeded(() => new Date(2026, 11, 21, 9, 0));
  const cycle = svc.createCycle({ planId: plan.id, name: 'Cycle 1' });
  const run = svc.recordRunForTest({
    cycleId: cycle.id, testId: 'lead-create', status: 'passed', durationMs: 1200,
  });
  const item = svc.itemsForCycle(cycle.id).find((i) => i.testId === 'lead-create')!;
  assert.equal(item.status, 'passed');
  assert.equal(item.lastRunId, run.id);
  assert.equal(svc.state.cycles[0].status, 'in-progress');
  assert.throws(
    () => svc.recordRunForTest({ cycleId: cycle.id, testId: 'nope', status: 'failed' }),
    /not part of cycle/,
  );
});

test('dashboard CSV export with quoting', () => {
  const { svc, plan } = seeded(() => new Date(2026, 11, 21, 9, 0));
  const cycle = svc.createCycle({ planId: plan.id, name: 'Cycle, "one"' });
  svc.recordRunForTest({ cycleId: cycle.id, testId: 'lead-create', status: 'passed' });
  svc.recordRunForTest({ cycleId: cycle.id, testId: 'lead-convert', status: 'failed' });
  svc.createDefect({ title: 'Convert broken', severity: 'critical' });
  const csv = svc.dashboardCsv();
  assert.match(csv, /Summary,Pass rate,50%/);
  assert.match(csv, /"Cycle, ""one""",2,2,1,1,0,0,0,100%,50%/);
  assert.match(csv, /critical,1/);
  assert.equal(dashboardToCsv(svc.state, plan.id), csv);
});

test('older state files without schedules still load', () => {
  const state = parseState({
    version: 1, plans: [], suites: [], cycles: [], items: [], defects: [], runs: [],
  });
  assert.deepEqual(state.schedules, []);
});
