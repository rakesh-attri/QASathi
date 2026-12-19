import type { Step } from '@orgsaathi/core';
import type { HealingSuggestion } from './types.js';

/**
 * Self-healing approval flow: suggestion -> approve/reject -> locator
 * updated. A proposal is inert until a human decides; approving
 * returns a NEW steps array with the repaired step swapped in, and
 * rejecting returns the original steps untouched. A proposal can be
 * decided exactly once.
 */

export type HealingProposalStatus = 'pending' | 'approved' | 'rejected';

export interface HealingProposal {
  id: string;
  status: HealingProposalStatus;
  suggestion: HealingSuggestion;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  /** Human note recorded with the decision, when given. */
  decisionNote?: string;
}

let counter = 0;

export function createHealingProposal(
  suggestion: HealingSuggestion,
  options: { id?: string; now?: () => Date } = {},
): HealingProposal {
  if (suggestion.status !== 'suggested' || !suggestion.proposedStep) {
    throw new Error(
      'There is no repair to approve: the healing suggestion found no confident replacement. ' +
        suggestion.reasoning,
    );
  }
  counter += 1;
  return {
    id: options.id ?? `healing-${Date.now().toString(36)}-${counter.toString(36)}`,
    status: 'pending',
    suggestion,
    createdAt: (options.now ?? (() => new Date()))().toISOString(),
  };
}

function decide(
  proposal: HealingProposal,
  decision: 'approved' | 'rejected',
  decidedBy: string,
  note: string | undefined,
  now: () => Date,
): void {
  if (proposal.status !== 'pending') {
    throw new Error(
      `This healing proposal was already ${proposal.status}` +
        `${proposal.decidedBy ? ` by ${proposal.decidedBy}` : ''}; create a fresh suggestion to decide again.`,
    );
  }
  if (!decidedBy.trim()) {
    throw new Error('Record who approved or rejected the repair (decidedBy is required).');
  }
  proposal.status = decision;
  proposal.decidedBy = decidedBy.trim();
  proposal.decidedAt = now().toISOString();
  if (note) proposal.decisionNote = note;
}

function replaceStep(steps: Step[], original: Step, replacement: Step): Step[] {
  let replaced = false;
  const walk = (list: Step[]): Step[] => list.map((step) => {
    if (!replaced && (step === original || (original.id && step.id === original.id))) {
      replaced = true;
      return replacement;
    }
    const record = step as unknown as Record<string, unknown>;
    let next = step;
    for (const key of ['children', 'elseChildren'] as const) {
      if (Array.isArray(record[key])) {
        next = { ...(next as unknown as Record<string, unknown>), [key]: walk(record[key] as Step[]) } as unknown as Step;
      }
    }
    return next;
  });
  const result = walk(steps);
  if (!replaced) {
    throw new Error(
      'The failed step is no longer in this test (it may have been edited or deleted), ' +
        'so the approved repair was not applied. Re-run healing on the current test.',
    );
  }
  return result;
}

export interface HealingDecisionResult {
  proposal: HealingProposal;
  /** Steps after the decision. Unchanged (same contents) on reject. */
  steps: Step[];
  applied: boolean;
}

/** Approve a proposal: returns steps with the locator repaired. */
export function approveHealingProposal(
  proposal: HealingProposal,
  steps: Step[],
  options: { decidedBy: string; note?: string; now?: () => Date },
): HealingDecisionResult {
  const proposed = proposal.suggestion.proposedStep;
  if (!proposed) throw new Error('This proposal has no replacement step to apply.');
  // Apply first: if the step vanished, the proposal stays pending.
  const updated = replaceStep(steps, proposal.suggestion.original, proposed);
  decide(proposal, 'approved', options.decidedBy, options.note, options.now ?? (() => new Date()));
  return { proposal, steps: updated, applied: true };
}

/** Reject a proposal: steps are returned exactly as given. */
export function rejectHealingProposal(
  proposal: HealingProposal,
  steps: Step[],
  options: { decidedBy: string; note?: string; now?: () => Date },
): HealingDecisionResult {
  decide(proposal, 'rejected', options.decidedBy, options.note, options.now ?? (() => new Date()));
  return { proposal, steps, applied: false };
}
