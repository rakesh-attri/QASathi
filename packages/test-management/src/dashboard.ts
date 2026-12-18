import type {
  CycleItemStatus,
  DefectSeverity,
  DefectStatus,
  TestManagementState,
} from './types.js';

export interface CycleProgress {
  cycleId: string;
  name: string;
  total: number;
  executed: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  notRun: number;
  /** 0..1 share of items that have an outcome. */
  progress: number;
  /** 0..1 share of executed items that passed; 0 when nothing ran. */
  passRate: number;
}

export interface Dashboard {
  planCount: number;
  activePlanCount: number;
  cycleCount: number;
  totalItems: number;
  executedItems: number;
  passedItems: number;
  failedItems: number;
  blockedItems: number;
  skippedItems: number;
  notRunItems: number;
  /** 0..1 share of executed items that passed; 0 when nothing ran. */
  passRate: number;
  openDefects: number;
  defectsBySeverity: Record<DefectSeverity, number>;
  defectsByStatus: Record<DefectStatus, number>;
  cycles: CycleProgress[];
}

const EXECUTED: ReadonlySet<CycleItemStatus> = new Set(['passed', 'failed', 'blocked', 'skipped']);

export function cycleProgress(state: TestManagementState, cycleId: string): CycleProgress {
  const cycle = state.cycles.find((c) => c.id === cycleId);
  const items = state.items.filter((i) => i.cycleId === cycleId);
  const count = (status: CycleItemStatus) => items.filter((i) => i.status === status).length;
  const executed = items.filter((i) => EXECUTED.has(i.status)).length;
  const passed = count('passed');
  return {
    cycleId,
    name: cycle?.name ?? cycleId,
    total: items.length,
    executed,
    passed,
    failed: count('failed'),
    blocked: count('blocked'),
    skipped: count('skipped'),
    notRun: count('not-run') + count('running'),
    progress: items.length === 0 ? 0 : executed / items.length,
    passRate: executed === 0 ? 0 : passed / executed,
  };
}

/** Aggregate the whole state (or one plan) into dashboard numbers. */
export function dashboard(state: TestManagementState, planId?: string): Dashboard {
  const plans = planId ? state.plans.filter((p) => p.id === planId) : state.plans;
  const cycles = planId ? state.cycles.filter((c) => c.planId === planId) : state.cycles;
  const cycleIds = new Set(cycles.map((c) => c.id));
  const items = state.items.filter((i) => cycleIds.has(i.cycleId));
  const count = (status: CycleItemStatus) => items.filter((i) => i.status === status).length;
  const executed = items.filter((i) => EXECUTED.has(i.status)).length;
  const passed = count('passed');

  const defectsBySeverity: Record<DefectSeverity, number> = {
    critical: 0, major: 0, minor: 0, trivial: 0,
  };
  const defectsByStatus: Record<DefectStatus, number> = {
    open: 0, 'in-progress': 0, fixed: 0, closed: 0, reopened: 0,
  };
  for (const defect of state.defects) {
    defectsBySeverity[defect.severity] += 1;
    defectsByStatus[defect.status] += 1;
  }

  return {
    planCount: plans.length,
    activePlanCount: plans.filter((p) => p.status === 'active').length,
    cycleCount: cycles.length,
    totalItems: items.length,
    executedItems: executed,
    passedItems: passed,
    failedItems: count('failed'),
    blockedItems: count('blocked'),
    skippedItems: count('skipped'),
    notRunItems: count('not-run') + count('running'),
    passRate: executed === 0 ? 0 : passed / executed,
    openDefects: state.defects.filter((d) => d.status !== 'fixed' && d.status !== 'closed').length,
    defectsBySeverity,
    defectsByStatus,
    cycles: cycles.map((c) => cycleProgress(state, c.id)),
  };
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(cells: Array<string | number>): string {
  return cells.map(csvCell).join(',');
}

/**
 * Dashboard as CSV: a summary section, one row per cycle, and defect
 * counts by severity and status. Percentages are whole numbers.
 */
export function dashboardToCsv(state: TestManagementState, planId?: string): string {
  const d = dashboard(state, planId);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const lines: string[] = [
    'Section,Metric,Value',
    csvRow(['Summary', 'Plans', d.planCount]),
    csvRow(['Summary', 'Active plans', d.activePlanCount]),
    csvRow(['Summary', 'Cycles', d.cycleCount]),
    csvRow(['Summary', 'Total items', d.totalItems]),
    csvRow(['Summary', 'Executed', d.executedItems]),
    csvRow(['Summary', 'Passed', d.passedItems]),
    csvRow(['Summary', 'Failed', d.failedItems]),
    csvRow(['Summary', 'Blocked', d.blockedItems]),
    csvRow(['Summary', 'Skipped', d.skippedItems]),
    csvRow(['Summary', 'Not run', d.notRunItems]),
    csvRow(['Summary', 'Pass rate', pct(d.passRate)]),
    csvRow(['Summary', 'Open defects', d.openDefects]),
    '',
    'Cycle,Total,Executed,Passed,Failed,Blocked,Skipped,Not run,Progress,Pass rate',
    ...d.cycles.map((c) => csvRow([
      c.name, c.total, c.executed, c.passed, c.failed, c.blocked, c.skipped,
      c.notRun, pct(c.progress), pct(c.passRate),
    ])),
    '',
    'Defects by severity,Count',
    ...Object.entries(d.defectsBySeverity).map(([k, v]) => csvRow([k, v])),
    '',
    'Defects by status,Count',
    ...Object.entries(d.defectsByStatus).map(([k, v]) => csvRow([k, v])),
  ];
  return `${lines.join('\n')}\n`;
}
