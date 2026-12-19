import { emptyState, type TestManagementState, type TestManagementStore } from './types.js';

/** In-memory store: tests, previews, and the renderer's working copy. */
export class InMemoryStore implements TestManagementStore {
  private state: TestManagementState;

  constructor(initial: TestManagementState = emptyState()) {
    this.state = structuredClone(initial);
  }

  async load(): Promise<TestManagementState> {
    return structuredClone(this.state);
  }

  async save(state: TestManagementState): Promise<void> {
    this.state = structuredClone(state);
  }
}

/** Validate and normalise parsed JSON into a state, or throw readably. */
export function parseState(raw: unknown): TestManagementState {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Test Management data is not an object.');
  }
  const candidate = raw as Partial<TestManagementState>;
  if (candidate.version !== 1) {
    throw new Error(`Unsupported Test Management data version: ${String(candidate.version)}`);
  }
  const arrays = ['plans', 'suites', 'cycles', 'items', 'defects', 'runs'] as const;
  for (const key of arrays) {
    if (!Array.isArray(candidate[key])) {
      throw new Error(`Test Management data is missing its ${key} list.`);
    }
  }
  // Schedules, members and the audit log arrived after v1 shipped;
  // older files load with empty lists rather than failing.
  for (const key of ['schedules', 'members', 'auditLog'] as const) {
    if (candidate[key] !== undefined && !Array.isArray(candidate[key])) {
      throw new Error(`Test Management data has an invalid ${key} list.`);
    }
  }
  return {
    ...candidate,
    schedules: candidate.schedules ?? [],
    members: candidate.members ?? [],
    auditLog: candidate.auditLog ?? [],
  } as TestManagementState;
}
