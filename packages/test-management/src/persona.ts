/**
 * Persona (run-as) model: the profile and permission sets a test
 * expects the signed-in Salesforce user to have, plus the API queries
 * and assertion steps that verify it.
 *
 * OrgSaathi cannot switch the signed-in user by itself — the host
 * connects as the persona's user (or uses Login As / a dedicated test
 * user). What this model guarantees is that a run can *prove* it is
 * executing as the intended persona before trusting its results:
 * build the queries, run them through the API, and assert the
 * profile and permission sets that come back.
 */

export interface Persona {
  id: string;
  name: string;
  /** Salesforce username of the persona's test user, when known. */
  username?: string;
  /** Expected profile name, for example "Sales User". */
  profileName?: string;
  /** Permission sets the user must have assigned. */
  permissionSets?: string[];
  /** Permission set groups the user must have assigned. */
  permissionSetGroups?: string[];
  /** Permission sets the user must NOT have (negative checks). */
  forbiddenPermissionSets?: string[];
}

/** Validate a persona; returns every problem found, in plain words. */
export function validatePersona(persona: Partial<Persona>): string[] {
  const problems: string[] = [];
  if (!persona.id?.trim()) problems.push('A persona needs an id.');
  if (!persona.name?.trim()) problems.push('A persona needs a name.');
  const hasExpectation = Boolean(
    persona.profileName?.trim() ||
      persona.permissionSets?.length ||
      persona.permissionSetGroups?.length ||
      persona.forbiddenPermissionSets?.length,
  );
  if (!hasExpectation) {
    problems.push(
      'A persona needs at least one expectation to verify: a profile name, ' +
        'permission sets, permission set groups, or forbidden permission sets.',
    );
  }
  for (const [field, list] of [
    ['permissionSets', persona.permissionSets],
    ['permissionSetGroups', persona.permissionSetGroups],
    ['forbiddenPermissionSets', persona.forbiddenPermissionSets],
  ] as const) {
    if (list?.some((v) => !v?.trim())) {
      problems.push(`${field} contains an empty name; remove it.`);
    }
  }
  const overlap = (persona.permissionSets ?? []).filter((ps) =>
    (persona.forbiddenPermissionSets ?? []).includes(ps),
  );
  if (overlap.length) {
    problems.push(
      `Permission set(s) ${overlap.join(', ')} are both required and forbidden; pick one.`,
    );
  }
  return problems;
}

/** Escape a value for a single-quoted SOQL string literal. */
export function soqlStringLiteral(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

export interface PersonaQueries {
  /** Current user + profile. One record expected. */
  userQuery: string;
  /** Permission set / group assignments for that user. */
  assignmentsQuery: string;
}

/**
 * Build the SOQL that verifies the current user. Identify the user by
 * username (from the persona or the connection) or by user id (from
 * the identity endpoint); SOQL cannot bind UserInfo directly, so one
 * of the two is required and the error says so.
 */
export function buildPersonaQueries(input: {
  username?: string;
  userId?: string;
}): PersonaQueries {
  const username = input.username?.trim();
  const userId = input.userId?.trim();
  if (!username && !userId) {
    throw new Error(
      'Persona verification needs the current username or user id: SOQL cannot ' +
        'reference the signed-in user directly. Pass the connection username, ' +
        'or the user id from the identity endpoint.',
    );
  }
  const userFilter = userId
    ? `Id = ${soqlStringLiteral(userId)}`
    : `Username = ${soqlStringLiteral(username!)}`;
  return {
    userQuery:
      'SELECT Id, Username, Name, IsActive, Profile.Name FROM User ' +
      `WHERE ${userFilter}`,
    assignmentsQuery:
      'SELECT PermissionSet.Name, PermissionSet.Label, ' +
      'PermissionSetGroup.DeveloperName, PermissionSetGroup.MasterLabel ' +
      'FROM PermissionSetAssignment ' +
      `WHERE AssigneeId IN (SELECT Id FROM User WHERE ${userFilter})`,
  };
}

/** What the org reported about the current user. */
export interface CurrentUserAccess {
  username?: string;
  profileName?: string;
  isActive?: boolean;
  permissionSets: string[];
  permissionSetGroups: string[];
}

interface SoqlRecord {
  [key: string]: unknown;
}

function nestedName(record: SoqlRecord, relation: string, field: string): string | undefined {
  const rel = record[relation] as SoqlRecord | null | undefined;
  const value = rel?.[field];
  return typeof value === 'string' && value ? value : undefined;
}

/**
 * Parse the two query results (REST query `records` arrays) into a
 * CurrentUserAccess. Permission set names are the API names; the
 * profile-owned permission set Salesforce auto-assigns is included,
 * so assert on the sets you care about rather than exact equality.
 */
export function parseCurrentUserAccess(
  userRecords: unknown,
  assignmentRecords: unknown,
): CurrentUserAccess {
  const users = Array.isArray(userRecords) ? (userRecords as SoqlRecord[]) : [];
  const assignments = Array.isArray(assignmentRecords)
    ? (assignmentRecords as SoqlRecord[])
    : [];
  const user = users[0];
  const permissionSets = new Set<string>();
  const permissionSetGroups = new Set<string>();
  for (const row of assignments) {
    const ps = nestedName(row, 'PermissionSet', 'Name');
    if (ps) permissionSets.add(ps);
    const group = nestedName(row, 'PermissionSetGroup', 'DeveloperName');
    if (group) permissionSetGroups.add(group);
  }
  return {
    ...(typeof user?.Username === 'string' ? { username: user.Username } : {}),
    ...(nestedName(user ?? {}, 'Profile', 'Name')
      ? { profileName: nestedName(user ?? {}, 'Profile', 'Name') }
      : {}),
    ...(typeof user?.IsActive === 'boolean' ? { isActive: user.IsActive } : {}),
    permissionSets: [...permissionSets].sort(),
    permissionSetGroups: [...permissionSetGroups].sort(),
  };
}

export interface PersonaCheck {
  kind: 'username' | 'profile' | 'permissionSet' | 'permissionSetGroup' | 'forbiddenPermissionSet' | 'active';
  expected: string;
  actual?: string;
  passed: boolean;
  detail: string;
}

export interface PersonaAssertionResult {
  personaId: string;
  passed: boolean;
  checks: PersonaCheck[];
}

/** Assert the org-reported access matches the persona. Never throws. */
export function assertPersonaAccess(
  persona: Persona,
  actual: CurrentUserAccess,
): PersonaAssertionResult {
  const problems = validatePersona(persona);
  if (problems.length) {
    throw new Error(`Persona is invalid: ${problems.join(' ')}`);
  }
  const checks: PersonaCheck[] = [];
  if (persona.username) {
    const passed = actual.username?.toLowerCase() === persona.username.toLowerCase();
    checks.push({
      kind: 'username',
      expected: persona.username,
      ...(actual.username ? { actual: actual.username } : {}),
      passed,
      detail: passed
        ? `Signed in as ${actual.username}.`
        : `Expected to run as ${persona.username} but the org reports ${actual.username ?? 'no user'}; ` +
          'results would not reflect this persona.',
    });
  }
  if (actual.isActive === false) {
    checks.push({
      kind: 'active',
      expected: 'active user',
      actual: 'inactive',
      passed: false,
      detail: 'The persona user is inactive in this org.',
    });
  }
  if (persona.profileName) {
    const passed = actual.profileName === persona.profileName;
    checks.push({
      kind: 'profile',
      expected: persona.profileName,
      ...(actual.profileName ? { actual: actual.profileName } : {}),
      passed,
      detail: passed
        ? `Profile is ${actual.profileName}.`
        : `Expected profile "${persona.profileName}" but the user has "${actual.profileName ?? 'none reported'}".`,
    });
  }
  for (const ps of persona.permissionSets ?? []) {
    const passed = actual.permissionSets.includes(ps);
    checks.push({
      kind: 'permissionSet',
      expected: ps,
      passed,
      detail: passed
        ? `Permission set ${ps} is assigned.`
        : `Permission set ${ps} is not assigned to this user (assigned: ${actual.permissionSets.join(', ') || 'none'}).`,
    });
  }
  for (const group of persona.permissionSetGroups ?? []) {
    const passed = actual.permissionSetGroups.includes(group);
    checks.push({
      kind: 'permissionSetGroup',
      expected: group,
      passed,
      detail: passed
        ? `Permission set group ${group} is assigned.`
        : `Permission set group ${group} is not assigned to this user (assigned: ${actual.permissionSetGroups.join(', ') || 'none'}).`,
    });
  }
  for (const ps of persona.forbiddenPermissionSets ?? []) {
    const passed = !actual.permissionSets.includes(ps);
    checks.push({
      kind: 'forbiddenPermissionSet',
      expected: `not ${ps}`,
      passed,
      detail: passed
        ? `Permission set ${ps} is correctly absent.`
        : `Permission set ${ps} must not be assigned for this persona, but it is; ` +
          'the test would pass with more access than the persona should have.',
    });
  }
  return { personaId: persona.id, passed: checks.every((c) => c.passed), checks };
}

/** Throwing variant for run gates: one readable message, all failures. */
export function requirePersonaAccess(
  persona: Persona,
  actual: CurrentUserAccess,
): PersonaAssertionResult {
  const result = assertPersonaAccess(persona, actual);
  if (!result.passed) {
    const failures = result.checks.filter((c) => !c.passed).map((c) => c.detail);
    throw new Error(
      `Persona "${persona.name}" check failed, so the run was stopped:\n- ${failures.join('\n- ')}`,
    );
  }
  return result;
}

/**
 * Assertion steps (existing `api.soql` step shape) a host can prepend
 * to a test so the run itself verifies the persona. The profile step
 * asserts Profile.Name; the assignments step fetches the permission
 * sets for the host to evaluate with assertPersonaAccess, because a
 * set-membership check across rows is not a single-field assertion.
 */
export function personaAssertSteps(
  persona: Persona,
  input: { username?: string; userId?: string; idPrefix?: string } = {},
): Array<Record<string, unknown>> {
  const queries = buildPersonaQueries({
    username: input.username ?? persona.username,
    ...(input.userId ? { userId: input.userId } : {}),
  });
  const prefix = input.idPrefix ?? `persona-${persona.id}`;
  const steps: Array<Record<string, unknown>> = [
    {
      id: `${prefix}-user`,
      type: 'api.soql',
      name: `Verify persona ${persona.name} (profile)`,
      query: queries.userQuery,
      ...(persona.profileName
        ? { assert: [{ field: 'Profile.Name', equals: persona.profileName }] }
        : {}),
    },
  ];
  if (
    persona.permissionSets?.length ||
    persona.permissionSetGroups?.length ||
    persona.forbiddenPermissionSets?.length
  ) {
    steps.push({
      id: `${prefix}-assignments`,
      type: 'api.soql',
      name: `Verify persona ${persona.name} (permission sets)`,
      query: queries.assignmentsQuery,
    });
  }
  return steps;
}
