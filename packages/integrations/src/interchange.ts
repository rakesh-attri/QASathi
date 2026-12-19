import type { TestManagementState, TestRef } from '@orgsaathi/test-management';
import { parseCsvRows, toCsv, xmlEscape } from './csv.js';

/**
 * Test interchange: export plans / cases / results as CSV or XML in
 * the column and element shapes common test-management tools import
 * (section/title/type/priority cases, status-per-result rows), and
 * import generic CSV test cases from spreadsheets or other tools.
 * Everything is derived from real Test Management state; nothing is
 * invented to fill a column.
 */

function planName(state: TestManagementState, planId: string): string {
  return state.plans.find((p) => p.id === planId)?.name ?? planId;
}

/** One row per test plan. */
export function exportPlansCsv(state: TestManagementState): string {
  return toCsv(
    ['ID', 'Name', 'Description', 'Status', 'Environment', 'Suites', 'Cycles', 'Created', 'Updated'],
    state.plans.map((plan) => [
      plan.id,
      plan.name,
      plan.description,
      plan.status,
      plan.environment,
      state.suites.filter((s) => s.planId === plan.id).length,
      state.cycles.filter((c) => c.planId === plan.id).length,
      plan.createdAt,
      plan.updatedAt,
    ]),
  );
}

/**
 * One row per test case in every suite, with the latest cycle result
 * for that case when one exists.
 */
export function exportCasesCsv(state: TestManagementState): string {
  const rows: Array<Array<string | number | undefined>> = [];
  for (const suite of state.suites) {
    for (const test of suite.tests) {
      const latest = [...state.runs]
        .filter((r) => r.testId === test.testId)
        .sort((a, b) => (a.finishedAt ?? a.startedAt).localeCompare(b.finishedAt ?? b.startedAt))
        .at(-1);
      rows.push([
        test.testId,
        test.name,
        suite.name,
        planName(state, suite.planId),
        'Automated',
        test.path,
        latest?.status,
        latest?.finishedAt ?? latest?.startedAt,
      ]);
    }
  }
  return toCsv(
    ['ID', 'Title', 'Section', 'Plan', 'Type', 'Path', 'Latest Result', 'Latest Run At'],
    rows,
  );
}

/** One row per recorded run result. */
export function exportResultsCsv(state: TestManagementState): string {
  const itemById = new Map(state.items.map((i) => [i.id, i]));
  const cycleById = new Map(state.cycles.map((c) => [c.id, c]));
  return toCsv(
    ['ID', 'Test ID', 'Test Title', 'Cycle', 'Plan', 'Status', 'Started', 'Finished', 'Duration (ms)', 'Comment', 'Defects'],
    state.runs.map((run) => {
      const item = itemById.get(run.cycleItemId);
      const cycle = item ? cycleById.get(item.cycleId) : undefined;
      const defects = state.defects
        .filter((d) => d.cycleItemId === run.cycleItemId)
        .map((d) => d.externalRef?.key ?? d.id)
        .join(' ');
      return [
        run.id,
        run.testId,
        item?.testName,
        cycle?.name,
        cycle ? planName(state, cycle.planId) : undefined,
        run.status,
        run.startedAt,
        run.finishedAt,
        run.durationMs,
        run.message,
        defects,
      ];
    }),
  );
}

/**
 * XML export: suites as sections of cases, plus a results block.
 * Shape follows the section/case/title layout external tools import.
 */
export function exportToXml(state: TestManagementState): string {
  const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<orgsaathi version="1">'];
  lines.push('  <plans>');
  for (const plan of state.plans) {
    lines.push(
      `    <plan id="${xmlEscape(plan.id)}" name="${xmlEscape(plan.name)}" status="${xmlEscape(plan.status)}"` +
        `${plan.environment ? ` environment="${xmlEscape(plan.environment)}"` : ''}>`,
    );
    if (plan.description) lines.push(`      <description>${xmlEscape(plan.description)}</description>`);
    lines.push('    </plan>');
  }
  lines.push('  </plans>', '  <suites>');
  for (const suite of state.suites) {
    lines.push(
      `    <suite id="${xmlEscape(suite.id)}" name="${xmlEscape(suite.name)}" plan="${xmlEscape(planName(state, suite.planId))}">`,
      '      <sections>',
      `        <section name="${xmlEscape(suite.name)}">`,
      '          <cases>',
    );
    for (const test of suite.tests) {
      lines.push(
        '            <case>',
        `              <id>${xmlEscape(test.testId)}</id>`,
        `              <title>${xmlEscape(test.name)}</title>`,
        '              <type>Automated</type>',
        ...(test.path ? [`              <path>${xmlEscape(test.path)}</path>`] : []),
        '            </case>',
      );
    }
    lines.push('          </cases>', '        </section>', '      </sections>', '    </suite>');
  }
  lines.push('  </suites>', '  <results>');
  const itemById = new Map(state.items.map((i) => [i.id, i]));
  for (const run of state.runs) {
    lines.push(
      `    <result id="${xmlEscape(run.id)}" test-id="${xmlEscape(run.testId)}" status="${xmlEscape(run.status)}">`,
      `      <title>${xmlEscape(itemById.get(run.cycleItemId)?.testName ?? run.testId)}</title>`,
      ...(run.message ? [`      <comment>${xmlEscape(run.message)}</comment>`] : []),
      ...(run.durationMs !== undefined ? [`      <elapsed>${xmlEscape(run.durationMs)}</elapsed>`] : []),
      '    </result>',
    );
  }
  lines.push('  </results>', '</orgsaathi>');
  return `${lines.join('\n')}\n`;
}

/* ---------------- generic CSV import ---------------- */

export interface ImportedTestCase {
  title: string;
  section?: string;
  description?: string;
  steps?: string;
  expected?: string;
  priority?: string;
  type?: string;
}

export interface CsvImportResult {
  cases: ImportedTestCase[];
  /** Row-level problems (1-based data row numbers); good rows still import. */
  errors: Array<{ row: number; message: string }>;
}

const HEADER_ALIASES: Record<keyof ImportedTestCase, string[]> = {
  title: ['title', 'name', 'test case', 'testcase', 'case title', 'summary'],
  section: ['section', 'suite', 'folder', 'module', 'component'],
  description: ['description', 'details', 'objective'],
  steps: ['steps', 'step', 'test steps', 'procedure'],
  expected: ['expected', 'expected result', 'expected results', 'result'],
  priority: ['priority', 'severity'],
  type: ['type', 'test type'],
};

/**
 * Import test cases from generic CSV (a spreadsheet export or another
 * tool's export). A title/name column is required; section, steps,
 * expected result and friends are picked up when present. Rows with
 * no title are reported, not silently dropped.
 */
export function importTestCasesCsv(text: string): CsvImportResult {
  if (!text.trim()) throw new Error('The CSV file is empty; nothing to import.');
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    throw new Error('The CSV file has a header but no test case rows.');
  }
  const headers = rows[0]!.map((h) => h.trim().toLowerCase());
  const column = new Map<keyof ImportedTestCase, number>();
  for (const [field, aliases] of Object.entries(HEADER_ALIASES) as Array<[keyof ImportedTestCase, string[]]>) {
    const index = headers.findIndex((h) => aliases.includes(h));
    if (index >= 0) column.set(field, index);
  }
  if (!column.has('title')) {
    throw new Error(
      `CSV has no title column (looked for: ${HEADER_ALIASES.title.join(', ')}). ` +
        `Found columns: ${rows[0]!.join(', ')}. Rename the test-name column to "Title" and retry.`,
    );
  }
  const cases: ImportedTestCase[] = [];
  const errors: CsvImportResult['errors'] = [];
  rows.slice(1).forEach((row, i) => {
    const get = (field: keyof ImportedTestCase): string | undefined => {
      const index = column.get(field);
      const value = index === undefined ? undefined : row[index]?.trim();
      return value ? value : undefined;
    };
    const title = get('title');
    if (!title) {
      errors.push({ row: i + 1, message: 'Row has no title; skipped.' });
      return;
    }
    cases.push({
      title,
      ...(get('section') ? { section: get('section') } : {}),
      ...(get('description') ? { description: get('description') } : {}),
      ...(get('steps') ? { steps: get('steps') } : {}),
      ...(get('expected') ? { expected: get('expected') } : {}),
      ...(get('priority') ? { priority: get('priority') } : {}),
      ...(get('type') ? { type: get('type') } : {}),
    });
  });
  return { cases, errors };
}

function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'test-case';
}

/**
 * Turn imported cases into suite test references with stable,
 * de-duplicated ids. The imported steps/expected text stays with the
 * caller to turn into real step files; references never invent steps.
 */
export function importedCasesToTestRefs(cases: ImportedTestCase[]): TestRef[] {
  const seen = new Map<string, number>();
  return cases.map((testCase) => {
    const base = `imported-${slug(testCase.title)}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { testId: count === 1 ? base : `${base}-${count}`, name: testCase.title };
  });
}
