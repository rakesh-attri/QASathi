import { dashboard, dashboardToCsv, type Dashboard } from './dashboard.js';
import {
  LOCAL_ACTOR,
  isTeamRole,
  queryAuditLog,
  requirePermission,
  type AuditQuery,
  type Permission,
} from './team.js';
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
  type Actor,
  type AuditEntry,
  type ExternalIssueRef,
  type TeamMember,
  type TeamRole,
  type TestPlan,
  type TestRef,
} from './types.js';

export interface ServiceOptions {
  /** Injectable for deterministic tests. */
  now?: () => Date;
  nextId?: (prefix: string) => string;
  /**
   * Who is acting. Mutations are permission-checked against this
   * actor's role and recorded in the audit log under their name.
   * Omit for the single local user (admin) behaviour.
   */
  actor?: Actor;
}

export interface SchedulerTickResult {
  /** Tick time, ISO timestamp. */
  at: string;
  dueScheduleIds: string[];
  createdCycles: Cycle[];
  /** One entry per notify call; failures are reported, not thrown. */
  notifications: Array<{ cycleId: string; scheduleId: string; ok: boolean; error?: string }>;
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
  readonly actor: Actor;

  constructor(state: TestManagementState = emptyState(), options: ServiceOptions = {}, store?: TestManagementStore) {
    this.state = state;
    // Pre-team state files may lack these lists.
    this.state.members ??= [];
    this.state.auditLog ??= [];
    this.now = options.now ?? (() => new Date());
    this.nextId = options.nextId ?? defaultId;
    this.store = store;
    this.actor = options.actor ?? LOCAL_ACTOR;
    if (!this.actor.id?.trim() || !this.actor.name?.trim() || !isTeamRole(this.actor.role)) {
      throw new Error('Actor needs an id, a name, and a role of admin, editor, or viewer.');
    }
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

  private guard(permission: Permission, action: string): void {
    requirePermission(this.actor, permission, action);
  }

  /** Append one audit entry. The log is persisted with the state. */
  private audit(
    action: string,
    entityType: AuditEntry['entityType'],
    entityId: string,
    detail?: string,
  ): void {
    (this.state.auditLog ??= []).push({
      id: this.nextId('audit'),
      at: this.stamp(),
      actorId: this.actor.id,
      actorName: this.actor.name,
      actorRole: this.actor.role,
      action,
      entityType,
      entityId,
      ...(detail ? { detail } : {}),
    });
  }

  /** Query the audit log (oldest first). Readable by every role. */
  auditLog(query: AuditQuery = {}): AuditEntry[] {
    return queryAuditLog(this.state.auditLog ?? [], query);
  }

  /* ---------------- team members ---------------- */

  members(): TeamMember[] {
    return [...(this.state.members ?? [])];
  }

  addMember(input: { id: string; name: string; email?: string; role: TeamRole }): TeamMember {
    this.guard('team.manage', 'add team members');
    if (!input.id.trim() || !input.name.trim()) {
      throw new Error('A team member needs an id and a name.');
    }
    if (!isTeamRole(input.role)) {
      throw new Error(`Unknown role "${String(input.role)}"; use admin, editor, or viewer.`);
    }
    if ((this.state.members ?? []).some((m) => m.id === input.id)) {
      throw new Error(`Team member already exists: ${input.id}`);
    }
    const member: TeamMember = {
      id: input.id.trim(),
      name: input.name.trim(),
      role: input.role,
      addedAt: this.stamp(),
      ...(input.email ? { email: input.email } : {}),
    };
    (this.state.members ??= []).push(member);
    this.audit('member.added', 'member', member.id, `${member.name} joined as ${member.role}`);
    return member;
  }

  setMemberRole(memberId: string, role: TeamRole): TeamMember {
    this.guard('team.manage', 'change team roles');
    if (!isTeamRole(role)) {
      throw new Error(`Unknown role "${String(role)}"; use admin, editor, or viewer.`);
    }
    const member = (this.state.members ?? []).find((m) => m.id === memberId);
    if (!member) throw new Error(`Team member not found: ${memberId}`);
    const admins = (this.state.members ?? []).filter((m) => m.role === 'admin');
    if (member.role === 'admin' && role !== 'admin' && admins.length <= 1) {
      throw new Error('Cannot demote the last admin; promote another member first.');
    }
    const from = member.role;
    member.role = role;
    this.audit('member.roleChanged', 'member', member.id, `${member.name}: ${from} -> ${role}`);
    return member;
  }

  removeMember(memberId: string): void {
    this.guard('team.manage', 'remove team members');
    const members = this.state.members ?? [];
    const index = members.findIndex((m) => m.id === memberId);
    if (index < 0) throw new Error(`Team member not found: ${memberId}`);
    if (members[index]!.role === 'admin' && members.filter((m) => m.role === 'admin').length <= 1) {
      throw new Error('Cannot remove the last admin; promote another member first.');
    }
    const [removed] = members.splice(index, 1);
    this.audit('member.removed', 'member', memberId, `${removed!.name} (${removed!.role}) removed`);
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
    this.guard('content.edit', 'create test plans');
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
    this.audit('plan.created', 'plan', plan.id, plan.name);
    return plan;
  }

  setPlanStatus(planId: string, status: PlanStatus): TestPlan {
    this.guard('content.edit', 'change test plan status');
    const plan = this.plan(planId);
    const from = plan.status;
    plan.status = status;
    plan.updatedAt = this.stamp();
    this.audit('plan.statusChanged', 'plan', plan.id, `${plan.name}: ${from} -> ${status}`);
    return plan;
  }

  createSuite(input: { planId: string; name: string; parentSuiteId?: string; tests?: TestRef[] }): Suite {
    this.guard('content.edit', 'create suites');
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
    this.audit('suite.created', 'suite', suite.id, suite.name);
    return suite;
  }

  addTestToSuite(suiteId: string, test: TestRef): Suite {
    this.guard('content.edit', 'add tests to suites');
    const suite = this.state.suites.find((s) => s.id === suiteId);
    if (!suite) throw new Error(`Suite not found: ${suiteId}`);
    if (!suite.tests.some((t) => t.testId === test.testId)) suite.tests.push(test);
    suite.updatedAt = this.stamp();
    this.audit('suite.testAdded', 'suite', suite.id, test.name);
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
    this.guard('content.edit', 'create cycles');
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
    this.audit('cycle.created', 'cycle', cycle.id, cycle.name);
    return cycle;
  }

  startCycle(cycleId: string): Cycle {
    this.guard('content.edit', 'start cycles');
    const cycle = this.cycle(cycleId);
    if (cycle.status === 'completed') throw new Error('A completed cycle cannot be restarted.');
    const wasPlanned = cycle.status === 'planned';
    cycle.status = 'in-progress';
    cycle.startedAt ??= this.stamp();
    cycle.updatedAt = this.stamp();
    if (wasPlanned) this.audit('cycle.started', 'cycle', cycle.id, cycle.name);
    return cycle;
  }

  completeCycle(cycleId: string): Cycle {
    this.guard('content.edit', 'complete cycles');
    const cycle = this.cycle(cycleId);
    const running = this.state.items.some((i) => i.cycleId === cycleId && i.status === 'running');
    if (running) throw new Error('Cycle still has running items; wait for them to finish.');
    cycle.status = 'completed';
    cycle.completedAt = this.stamp();
    cycle.updatedAt = this.stamp();
    this.audit('cycle.completed', 'cycle', cycle.id, cycle.name);
    return cycle;
  }

  setItemStatus(itemId: string, status: CycleItemStatus): CycleItem {
    this.guard('content.edit', 'change cycle item status');
    const item = this.item(itemId);
    const cycle = this.cycle(item.cycleId);
    if (cycle.status === 'completed') {
      throw new Error('Items in a completed cycle are read-only.');
    }
    if (status === 'running' && cycle.status === 'planned') this.startCycle(cycle.id);
    const from = item.status;
    item.status = status;
    item.updatedAt = this.stamp();
    this.audit('cycleItem.statusChanged', 'cycleItem', item.id, `${item.testName}: ${from} -> ${status}`);
    return item;
  }

  assignItem(itemId: string, assignee: string | undefined): CycleItem {
    this.guard('content.edit', 'assign cycle items');
    const item = this.item(itemId);
    if (assignee) item.assignee = assignee;
    else delete item.assignee;
    item.updatedAt = this.stamp();
    this.audit('cycleItem.assigned', 'cycleItem', item.id, assignee ? `${item.testName} -> ${assignee}` : `${item.testName} unassigned`);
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
    this.guard('content.edit', 'record run results');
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
    this.audit('run.recorded', 'run', run.id, `${item.testName}: ${input.status}`);
    return run;
  }

  /* ---------------- defects ---------------- */

  createDefect(input: {
    title: string;
    description?: string;
    severity?: DefectSeverity;
    cycleItemId?: string;
  }): Defect {
    this.guard('content.edit', 'create defects');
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
    this.audit('defect.created', 'defect', defect.id, defect.title);
    return defect;
  }

  setDefectStatus(defectId: string, status: DefectStatus): Defect {
    this.guard('content.edit', 'change defect status');
    const defect = this.state.defects.find((d) => d.id === defectId);
    if (!defect) throw new Error(`Defect not found: ${defectId}`);
    const from = defect.status;
    defect.status = status;
    defect.updatedAt = this.stamp();
    this.audit('defect.statusChanged', 'defect', defect.id, `${defect.title}: ${from} -> ${status}`);
    return defect;
  }

  /** Link a defect to an external tracker issue (for example Jira). */
  setDefectExternalRef(defectId: string, ref: ExternalIssueRef | undefined): Defect {
    this.guard('content.edit', 'link defects to external trackers');
    const defect = this.state.defects.find((d) => d.id === defectId);
    if (!defect) throw new Error(`Defect not found: ${defectId}`);
    if (ref && (!ref.provider.trim() || !ref.key.trim())) {
      throw new Error('An external issue link needs a provider and an issue key.');
    }
    if (ref) defect.externalRef = { ...ref };
    else delete defect.externalRef;
    defect.updatedAt = this.stamp();
    this.audit(
      'defect.externalRefChanged', 'defect', defect.id,
      ref ? `${defect.title} linked to ${ref.provider} ${ref.key}` : `${defect.title} unlinked`,
    );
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
    this.guard('content.edit', 'create schedules');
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
    this.audit('schedule.created', 'schedule', schedule.id, schedule.name);
    return schedule;
  }

  setScheduleEnabled(scheduleId: string, enabled: boolean): Schedule {
    this.guard('content.edit', 'change schedules');
    const schedule = (this.state.schedules ?? []).find((x) => x.id === scheduleId);
    if (!schedule) throw new Error(`Schedule not found: ${scheduleId}`);
    schedule.enabled = enabled;
    if (enabled) schedule.nextRunAt = nextRunAt(schedule, this.now()).toISOString();
    schedule.updatedAt = this.stamp();
    this.audit('schedule.enabledChanged', 'schedule', schedule.id, `${schedule.name}: ${enabled ? 'enabled' : 'disabled'}`);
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
      created.push(...this.runDueSchedulesFor(schedule, at));
    }
    return created;
  }

  /**
   * One daemon-less scheduler tick: create cycles for every due
   * schedule and report what happened. The host calls this on a
   * timer (desktop), from cron/CI (CLI `cycle due`), or on startup —
   * OrgSaathi itself runs no background daemon. `notify` is called
   * once per created cycle (for example to send a webhook); a notify
   * failure is collected in the result, never thrown, so one broken
   * receiver cannot stop the remaining schedules.
   */
  async runSchedulerTick(
    at: Date = this.now(),
    notify?: (cycle: Cycle, schedule: Schedule) => Promise<void> | void,
  ): Promise<SchedulerTickResult> {
    const due = this.dueSchedules(at);
    const created: Cycle[] = [];
    const notifications: SchedulerTickResult['notifications'] = [];
    for (const schedule of due) {
      const [cycle] = this.runDueSchedulesFor(schedule, at);
      if (!cycle) continue;
      created.push(cycle);
      if (notify) {
        try {
          await notify(cycle, schedule);
          notifications.push({ cycleId: cycle.id, scheduleId: schedule.id, ok: true });
        } catch (error) {
          notifications.push({
            cycleId: cycle.id,
            scheduleId: schedule.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    return { at: at.toISOString(), dueScheduleIds: due.map((s) => s.id), createdCycles: created, notifications };
  }

  private runDueSchedulesFor(schedule: Schedule, at: Date): Cycle[] {
    if (!isScheduleDue(schedule, at)) return [];
    const dateLabel = at.toISOString().slice(0, 10);
    const cycle = this.createCycle({
      planId: schedule.planId,
      name: `${schedule.name} ${dateLabel}`,
      environment: schedule.environment,
      scheduleId: schedule.id,
    });
    schedule.lastRunAt = at.toISOString();
    schedule.nextRunAt = nextRunAt(schedule, at).toISOString();
    schedule.updatedAt = this.stamp();
    return [cycle];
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
