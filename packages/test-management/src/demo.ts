import { TestManagementService } from './service.js';
import type { TestManagementState } from './types.js';

/**
 * Deterministic demo data for screenshots and first-run previews.
 * Never written to the user's store unless they choose to keep it.
 */
export function demoState(): TestManagementState {
  let n = 0;
  const service = new TestManagementService(
    undefined,
    {
      now: () => new Date('2026-12-18T10:00:00.000Z'),
      nextId: (prefix) => `${prefix}-${++n}`,
    },
  );

  const plan = service.createPlan({
    name: 'Sales Regression — Winter Release',
    description: 'Core Sales flows before the seasonal Salesforce release.',
    environment: 'Sandbox',
  });
  service.setPlanStatus(plan.id, 'active');

  const sales = service.createSuite({
    planId: plan.id,
    name: 'Sales',
    tests: [
      { testId: 'lead-convert', name: 'Create and Convert Lead' },
      { testId: 'opportunity-stage', name: 'Opportunity Stage Path' },
      { testId: 'quote-approval', name: 'Quote Approval Flow' },
    ],
  });
  service.createSuite({
    planId: plan.id,
    name: 'Service',
    tests: [
      { testId: 'case-escalation', name: 'Case Escalation Rules' },
      { testId: 'knowledge-publish', name: 'Knowledge Article Publish' },
    ],
  });
  service.createSuite({
    planId: plan.id,
    name: 'Lead Data Quality',
    parentSuiteId: sales.id,
    tests: [{ testId: 'lead-dedup', name: 'Duplicate Lead Check' }],
  });

  const cycle = service.createCycle({
    planId: plan.id,
    name: 'Cycle 3 — Release Candidate',
    environment: 'Sandbox',
  });
  const items = service.itemsForCycle(cycle.id);
  const byTest = (testId: string) => items.find((i) => i.testId === testId)!;
  service.recordRun({ cycleItemId: byTest('lead-convert').id, status: 'passed', durationMs: 42_000 });
  service.recordRun({ cycleItemId: byTest('opportunity-stage').id, status: 'passed', durationMs: 35_500 });
  service.recordRun({
    cycleItemId: byTest('quote-approval').id,
    status: 'failed',
    durationMs: 28_100,
    message: 'Expected approval status Approved, found Pending.',
  });
  service.recordRun({ cycleItemId: byTest('case-escalation').id, status: 'blocked', message: 'Waiting on test data.' });
  service.assignItem(byTest('knowledge-publish').id, 'Rakesh');

  service.createDefect({
    title: 'Quote approval stays Pending after manager approves',
    description: 'Approval step completes but the quote status does not update.',
    severity: 'major',
    cycleItemId: byTest('quote-approval').id,
  });
  const minor = service.createDefect({
    title: 'Lead Status picklist order differs from layout',
    severity: 'minor',
  });
  service.setDefectStatus(minor.id, 'in-progress');

  return service.state;
}
