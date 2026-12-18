import { dashboard, dashboardToCsv, type Dashboard } from './dashboard.js';
import { isScheduleDue, nextRunAt, validateScheduleInput } from './schedule.js';
import {
  emptyState,
  type Cycle,
  type CycleItem,
  type CycleItemStatus,
  type Defect,
  type DefectSeverity,
  type DefectStatus,
  type PlanStatus,
  type RunResult,
  type RunStatus,
  type Schedule,
  type ScheduleFrequency,
  type Suite,
  type TestManagementState,
  type TestManagementStore,
  type TestPlan,
  type TestRef,
} from './types.js';

export interface ServiceOptions {
  /** Injectable for deterministic tests. */
  now?: () => Date;
  nextId?: (prefix: string) => string;
}

let counter = 0;
function defaultId(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}`;
}

/**
 * Domain service over a TestManagementState. Mutations update the state
 * in place and stamp updatedAt; call persist() to write through the
 * store. Status transitions are validated so a cycle cannot silently
 * jump from planned to completed with items still running, and a run
 * result always lands on its cycle item.
 */
export class TestManagementService {
  readonly state: TestManagementState;
  private readonly now: () => Date;
  private readonly nextId: (prefix: string) => string;
  private readonly store?: TestManagementStore;

  constructor(state: TestManagementState = emptyState(), options: ServiceOptions = {}, store?: TestManagementStore) {
    this.state = state;
    this.now = options.now ?? (() => new Date());
    this.nextId = options.nextId ?? defaultId;
    this.store = store;
  }

  static async open(store: TestManagementStore, options: ServiceOptions = {}): Promise<TestManagementService> {
    return new TestManagementService(await store.load(), options, store);
  }

  async persist(): Promise<void> {
    if (this.store) await this.store.save(structuredClone(this.state));
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  private plan(id: string): TestPlan {
    const plan = this.state.plans.find((p) => p.id === id);
    if (!plan) throw new Error(`Test plan not found: ${id}`);
    return plan;
  }

  private cycle(id: string): Cycle {
    const cycle = this.state.cycles.find((c) => c.id === id);
    if (!cycle) throw new Error(`Cycle not found: ${id}`);
    return cycle;
  }

  private item(id: string): CycleItem {
    const item = this.state.items.find((i) => i.id === id);
    if (!item) throw new Error(`Cycle item not found: ${id}`);
    return item;
  }

  /* ---------------- plans & suites ---------------- */

  createPlan(input: { name: string; description?: string; environment?: string }): TestPlan {
    const at = this.stamp();
    const plan: TestPlan = {
      id: this.nextId('plan'),
      name: input.name.trim(),
      status: 'draft',
      createdAt: at,
      updatedAt: at,
      ...(input.description ? { description: input.description } : {}),
      ...(input.environment ? { environment: input.environment } : {}),
    };
    if (!plan.name) throw new Error('A test plan needs a name.');
    this.state.plans.push(plan);
    return plan;
  }

  setPlanStatus(planId: string, status: PlanStatus): TestPlan {
    const plan = this.plan(planId);
    plan.status = status;
    plan.updatedAt = this.stamp();
    return plan;
  }

  createSuite(input: { planId: string; name: string; parentSuiteId?: string; tests?: TestRef[] }): Suite {
    this.plan(input.planId);
    if (input.parentSuiteId) {
      const parent = this.state.suites.find((s) => s.id === input.parentSuiteId);
      if (!parent || parent.planId !== input.planId) {
        throw new Error(`Parent suite not found in this plan: ${input.parentSuiteId}`);
      }
    }
    const at = this.stamp();
    const suite: Suite = {
      id: this.nextId('suite'),
      planId: input.planId,
      name: input.name.trim(),
      tests: [...(input.tests ?? [])],
      createdAt: at,
      updatedAt: at,
      ...(input.parentSuiteId ? { parentSuiteId: input.parentSuiteId } : {}),
    };
    if (!suite.name) throw new Error('A suite needs a name.');
    this.state.suites.push(suite);
    return suite;
  }

  addTestToSuite(suiteId: string, test: TestRef): Suite {
    const suite = this.state.suites.find((s) => s.id === suiteId);
    if (!suite) throw new Error(`Suite not found: ${suiteId}`);
    if (!suite.tests.some((t) => t.testId === test.testId)) suite.tests.push(test);
    suite.updatedAt = this.stamp();
    return suite;
  }

  /** Suites of a plan as a nested tree, roots first. */
  suiteTree(planId: string): Array<{ suite: Suite; children: ReturnType<TestManagementService['suiteTree']> }> {
    const build = (parentSuiteId?: string): ReturnType<TestManagementService['suiteTree']> =>
      this.state.suites
        .filter((s) => s.planId === planId && s.parentSuiteId === parentSuiteId)
        .map((suite) => ({ suite, children: build(suite.id) }));
    return build(undefined);
  }

  /* ---------------- cycles & items ---------------- */

  /**
   * Create a cycle and seed one item per test in the plan's suites
   * (deduplicated by testId), all starting as not-run.
   */
  createCycle(input: { planId: string; name: string; environment?: string; scheduleId?: string }): Cycle {
    this.plan(input.planId);
    const at = this.stamp();
    const cycle: Cycle = {
      id: this.nextId('cycle'),
      planId: input.planId,
      name: input.name.trim(),
      status: 'planned',
      createdAt: at,
      updatedAt: at,
      ...(input.environment ? { environment: input.environment } : {}),
      ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}),
    };
    if (!cycle.name) throw new Error('A cycle needs a name.');
    this.state.cycles.push(cycle);

    const seen = new Set<string>();
    for (const suite of this.state.suites.filter((s) => s.planId === input.planId)) {
      for (const test of suite.tests) {
        if (seen.has(test.testId)) continue;
        seen.add(test.testId);
        this.state.items.push({
          id: this.nextId('item'),
          cycleId: cycle.id,
          testId: test.testId,
          testName: test.name,
          suiteId: suite.id,
          status: 'not-run',
          updatedAt: at,
        });
      }
    }
    return cycle;
  }

  startCycle(cycleId: string): Cycle {
    const cycle = this.cycle(cycleId);
    if (cycle.status === 'completed') throw new Error('A completed cycle cannot be restarted.');
    cycle.status = 'in-progress';
    cycle.startedAt ??= this.stamp();
    cycle.updatedAt = this.stamp();
    return cycle;
  }

  completeCycle(cycleId: string): Cycle {
    const cycle = this.cycle(cycleId);
    const running = this.state.items.some((i) => i.cycleId === cycleId && i.status === 'running');
    if (running) throw new Error('Cycle still has running items; wait for them to finish.');
    cycle.status = 'completed';
    cycle.completedAt = this.stamp();
    cycle.updatedAt = this.stamp();
    return cycle;
  }

  setItemStatus(itemId: string, status: CycleItemStatus): CycleItem {
    const item = this.item(itemId);
    const cycle = this.cycle(item.cycleId);
    if (cycle.status === 'completed') {
      throw new Error('Items in a completed cycle are read-only.');
    }
    if (status === 'running' && cycle.status === 'planned') this.startCycle(cycle.id);
    item.status = status;
    item.updatedAt = this.stamp();
    return item;
  }

  assignItem(itemId: string, assignee: string | undefined): CycleItem {
    const item = this.item(itemId);
    if (assignee) item.assignee = assignee;
    else delete item.assignee;
    item.updatedAt = this.stamp();
    return item;
  }

  /**
   * Record a finished run against a cycle item: stores the RunResult,
   * moves the item to the run outcome, and starts the cycle if needed.
   */
  recordRun(input: {
    cycleItemId: string;
    status: RunStatus;
    startedAt?: string;
    durationMs?: number;
    message?: string;
  }): RunResult {
    const item = this.item(input.cycleItemId);
    const cycle = this.cycle(item.cycleId);
    if (cycle.status === 'completed') {
      throw new Error('Cannot record a run in a completed cycle.');
    }
    if (cycle.status === 'planned') this.startCycle(cycle.id);
    const finishedAt = this.stamp();
    const run: RunResult = {
      id: this.nextId('run'),
      cycleItemId: item.id,
      testId: item.testId,
      status: input.status,
      startedAt: input.startedAt ?? finishedAt,
      finishedAt,
      ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
      ...(input.message ? { message: input.message } : {}),
    };
    this.state.runs.push(run);
    item.status = input.status;
    item.lastRunId = run.id;
    item.updatedAt = finishedAt;
    return run;
  }

  /* ---------------- defects ---------------- */

  createDefect(input: {
    title: string;
    description?: string;
    severity?: DefectSeverity;
    cycleItemId?: string;
  }): Defect {
    const at = this.stamp();
    const item = input.cycleItemId ? this.item(input.cycleItemId) : undefined;
    const defect: Defect = {
      id: this.nextId('defect'),
      title: input.title.trim(),
      severity: input.severity ?? 'major',
      status: 'open',
      createdAt: at,
      updatedAt: at,
      ...(input.description ? { description: input.description } : {}),
      ...(item ? { cycleItemId: item.id, testId: item.testId } : {}),
    };
    if (!defect.title) throw new Error('A defect needs a title.');
    this.state.defects.push(defect);
    return defect;
  }

  setDefectStatus(defectId: string, status: DefectStatus): Defect {
    const defect = this.state.defects.find((d) => d.id === defectId);
    if (!defect) throw new Error(`Defect not found: ${defectId}`);
    defect.status = status;
    defect.updatedAt = this.stamp();
    return defect;
  }

  /* ---------------- schedules ---------------- */

  createSchedule(input: {
    planId: string;
    name: string;
    frequency: ScheduleFrequency;
    time: string;
    weekday?: number;
    environment?: string;
    enabled?: boolean;
  }): Schedule {
    this.plan(input.planId);
    validateScheduleInput(input);
    const at = this.stamp();
    const schedule: Schedule = {
      id: this.nextId('schedule'),
      planId: input.planId,
      name: input.name.trim(),
      frequency: input.frequency,
      time: input.time,
      enabled: input.enabled ?? true,
      nextRunAt: nextRunAt(input, this.now()).toISOString(),
      createdAt: at,
      updatedAt: at,
      ...(input.weekday !== undefined ? { weekday: input.weekday } : {}),
      ...(input.environment ? { environment: input.environment } : {}),
    };
    if (!schedule.name) throw new Error('A schedule needs a name.');
    (this.state.schedules ??= []).push(schedule);
    return schedule;
  }

  setScheduleEnabled(scheduleId: string, enabled: boolean): Schedule {
    const schedule = (this.state.schedules ?? []).find((x) => x.id === scheduleId);
    if (!schedule) throw new Error(`Schedule not found: ${scheduleId}`);
    schedule.enabled = enabled;
    if (enabled) schedule.nextRunAt = nextRunAt(schedule, this.now()).toISOString();
    schedule.updatedAt = this.stamp();
    return schedule;
  }

  /** Enabled schedules whose next run time has arrived. */
  dueSchedules(at: Date = this.now()): Schedule[] {
    return (this.state.schedules ?? []).filter((x) => isScheduleDue(x, at));
  }

  /**
   * Create a cycle for every due schedule and advance each schedule to
   * its next occurrence. Returns the cycles created (possibly none),
   * so a scheduler tick in the app or CLI is one call.
   */
  runDueSchedules(at: Date = this.now()): Cycle[] {
    const created: Cycle[] = [];
    for (const schedule of this.dueSchedules(at)) {
      const dateLabel = at.toISOString().slice(0, 10);
      created.push(this.createCycle({
        planId: schedule.planId,
        name: `${schedule.name} ${dateLabel}`,
        environment: schedule.environment,
        scheduleId: schedule.id,
      }));
      schedule.lastRunAt = at.toISOString();
      schedule.nextRunAt = nextRunAt(schedule, at).toISOString();
      schedule.updatedAt = this.stamp();
    }
    return created;
  }

  /**
   * Auto-link a finished run into a cycle by test id: finds the cycle
   * item for the test and records the run against it. This is what
   * the Runner/CLI call after executing a test in a cycle.
   */
  recordRunForTest(input: {
    cycleId: string;
    testId: string;
    status: RunStatus;
    startedAt?: string;
    durationMs?: number;
    message?: string;
  }): RunResult {
    const item = this.state.items.find(
      (i) => i.cycleId === input.cycleId && i.testId === input.testId,
    );
    if (!item) {
      throw new Error(`Test ${input.testId} is not part of cycle ${input.cycleId}, so its run cannot be linked.`);
    }
    return this.recordRun({ ...input, cycleItemId: item.id });
  }

  dashboardCsv(planId?: string): string {
    return dashboardToCsv(this.state, planId);
  }

  /* ---------------- queries ---------------- */

  dashboard(planId?: string): Dashboard {
    return dashboard(this.state, planId);
  }

  itemsForCycle(cycleId: string): CycleItem[] {
    return this.state.items.filter((i) => i.cycleId === cycleId);
  }
}
