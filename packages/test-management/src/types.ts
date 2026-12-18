/**
 * OrgSaathi Test Management domain model.
 *
 * Plans, suites, cycles, defects and dashboards live inside the desktop
 * app. Nothing here depends on Salesforce, Electron, or a database: the
 * state is a plain JSON-serialisable object behind a storage interface,
 * so the same domain runs in the renderer, the CLI, and tests.
 */

export type PlanStatus = 'draft' | 'active' | 'completed' | 'archived';
export type CycleStatus = 'planned' | 'in-progress' | 'completed';
export type CycleItemStatus =
  | 'not-run'
  | 'running'
  | 'passed'
  | 'failed'
  | 'blocked'
  | 'skipped';
export type RunStatus = 'passed' | 'failed' | 'blocked' | 'skipped';
export type DefectSeverity = 'critical' | 'major' | 'minor' | 'trivial';
export type DefectStatus = 'open' | 'in-progress' | 'fixed' | 'closed' | 'reopened';

/** A reference to a test case owned by Studio (a `.testcase.json` file). */
export interface TestRef {
  testId: string;
  name: string;
  /** Project-relative path of the test case file, when known. */
  path?: string;
}

export interface TestPlan {
  id: string;
  name: string;
  description?: string;
  status: PlanStatus;
  /** Environment Profile the plan targets, e.g. "Sandbox". */
  environment?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Suite {
  id: string;
  planId: string;
  name: string;
  /** Suites nest: a suite may sit inside another suite of the same plan. */
  parentSuiteId?: string;
  tests: TestRef[];
  createdAt: string;
  updatedAt: string;
}

export interface Cycle {
  id: string;
  planId: string;
  name: string;
  status: CycleStatus;
  environment?: string;
  /** Set when a schedule created this cycle. */
  scheduleId?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CycleItem {
  id: string;
  cycleId: string;
  testId: string;
  testName: string;
  suiteId?: string;
  status: CycleItemStatus;
  assignee?: string;
  lastRunId?: string;
  updatedAt: string;
}

export interface Defect {
  id: string;
  title: string;
  description?: string;
  severity: DefectSeverity;
  status: DefectStatus;
  /** The cycle item that exposed the defect, when raised from a run. */
  cycleItemId?: string;
  testId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RunResult {
  id: string;
  cycleItemId: string;
  testId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  message?: string;
}

export type ScheduleFrequency = 'daily' | 'weekly';

/** Recurring cycle creation for a plan, e.g. weekly regression. */
export interface Schedule {
  id: string;
  planId: string;
  name: string;
  frequency: ScheduleFrequency;
  /** Local time "HH:MM" (24-hour) the cycle is created. */
  time: string;
  /** Weekly only: 0 (Sunday) to 6 (Saturday). */
  weekday?: number;
  environment?: string;
  enabled: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TestManagementState {
  version: 1;
  plans: TestPlan[];
  suites: Suite[];
  cycles: Cycle[];
  items: CycleItem[];
  defects: Defect[];
  runs: RunResult[];
  schedules: Schedule[];
}

export function emptyState(): TestManagementState {
  return { version: 1, plans: [], suites: [], cycles: [], items: [], defects: [], runs: [], schedules: [] };
}

/** Persistence behind an interface: in-memory, JSON file, or SQLite later. */
export interface TestManagementStore {
  load(): Promise<TestManagementState>;
  save(state: TestManagementState): Promise<void>;
}
