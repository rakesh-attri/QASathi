import { dialog, ipcMain } from 'electron';
import * as fs from 'node:fs';
import {
  destructiveSteps,
  type AdminGuardsService,
  type GuardTarget,
} from './services/admin-guards-service';
import type { AuditService } from './services/audit-service';
import type {
  DataFactoryGenerateRequest,
  DataFactoryService,
} from './services/data-factory-service';
import type { JiraConfigInput, JiraConfigService } from './services/jira-config-service';
import type {
  DebugStartRequest,
  MultiOrgRunRequest,
  RunnerService,
} from './services/runner-service';
import { withScreenshotData } from './runner-ipc';

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

function toResult<T>(run: () => Promise<T> | T): Promise<IpcResult<T>> {
  return Promise.resolve()
    .then(run)
    .then((value) => ({ ok: true as const, value }))
    .catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : 'Something went wrong.',
    }));
}

/**
 * Wave 2A desktop integration IPC:
 * - data-factory:generate / :list / :cleanup
 * - audit:list
 * - admin-guards:get / :save
 * - jira:config-get / :config-save / :test-connection
 * - debug:start / :step-forward / :step-back / :pause / :resume /
 *   :abort / :state (state also streams on the debug:state channel;
 *   builder:start is debug:start with mode "builder")
 * - runner:run-across-connections (multi-org, results per connection)
 * - runner:export-pdf-report
 *
 * Handlers are built by createWave2aHandlers so tests can drive them
 * with fakes, without Electron. Admin guards are enforced here (and
 * in ipc.ts / runner-ipc.ts for connect and normal runs) before any
 * org is touched.
 */
export interface Wave2aDeps {
  isProjectOpen: () => boolean;
  guards: AdminGuardsService;
  audit: AuditService;
  dataFactory: DataFactoryService;
  jira: JiraConfigService;
  runner: RunnerService;
  /** Connected org as a guard target, or null when signed out. */
  activeTarget: () => GuardTarget | null;
  /** Guard target for a persona id; throws when it no longer exists. */
  personaTarget: (personaId: string) => GuardTarget;
  /** Native production-confirmation dialog; false refuses the action. */
  confirmProduction: (target: GuardTarget, action: string) => Promise<boolean>;
  /** Save-dialog for PDF export; null means cancelled. Injectable for tests. */
  showSavePdf?: (defaultFileName: string) => Promise<string | null>;
  writeFile?: (filePath: string, data: Uint8Array) => void;
}

const NO_PROJECT = 'Open or create a project first.';

function requireProject(deps: Wave2aDeps): void {
  if (!deps.isProjectOpen()) throw new Error(NO_PROJECT);
}

/**
 * Enforce admin guards for running the given tests against the
 * active org. No connected org means no guard decision here: the
 * runner itself reports the missing connection.
 */
export async function enforceRunGuards(
  deps: Pick<Wave2aDeps, 'guards' | 'activeTarget' | 'confirmProduction'>,
  testCases: unknown[],
  options: { confirmProduction?: boolean; action?: string } = {},
): Promise<void> {
  const target = deps.activeTarget();
  if (!target) return;
  const destructive = testCases.some((testCase) => destructiveSteps(testCase).length > 0);
  await deps.guards.enforce(target, {
    action: options.action ?? 'run tests',
    destructive,
    ...(options.confirmProduction ? { confirmProduction: true } : {}),
    confirm: deps.confirmProduction,
  });
}

export type Wave2aHandler = (...args: never[]) => Promise<IpcResult<unknown>>;

export function createWave2aHandlers(
  deps: Wave2aDeps,
): Record<string, Wave2aHandler> {
  const handlers: Record<string, (...args: never[]) => Promise<IpcResult<unknown>>> = {
    'data-factory:generate': (request: DataFactoryGenerateRequest) =>
      toResult(async () => {
        requireProject(deps);
        const target = deps.activeTarget();
        if (target) {
          await deps.guards.enforce(target, {
            action: 'generate test records',
            skipProdConfirm: true,
          });
        }
        const records = await deps.dataFactory.generate(request);
        await deps.audit.appendBestEffort({
          action: 'data.generated',
          detail:
            `Generated ${records.length} ${request.object} record(s) tagged "${request.tag}".`,
          entityType: 'run',
          entityId: request.tag,
          ...(target?.instanceUrl ? { org: target.instanceUrl } : {}),
        });
        return records;
      }),
    'data-factory:list': (tag?: string) =>
      toResult(() => {
        requireProject(deps);
        return deps.dataFactory.list(tag);
      }),
    'data-factory:cleanup': (tag: string) =>
      toResult(async () => {
        requireProject(deps);
        const target = deps.activeTarget();
        if (target) {
          await deps.guards.enforce(target, {
            action: 'delete generated test records',
            destructive: true,
            skipProdConfirm: true,
          });
        }
        const result = await deps.dataFactory.cleanup(tag);
        await deps.audit.appendBestEffort({
          action: 'data.cleanedUp',
          detail:
            `Cleaned up ${result.deleted} generated record(s) tagged "${tag}"` +
            (result.failed.length > 0 ? `; ${result.failed.length} could not be deleted.` : '.'),
          entityType: 'run',
          entityId: tag,
          ...(target?.instanceUrl ? { org: target.instanceUrl } : {}),
        });
        return result;
      }),
    'audit:list': (options?: { limit?: number }) =>
      toResult(() => {
        requireProject(deps);
        return deps.audit.list(options ?? {});
      }),
    'admin-guards:get': () =>
      toResult(() => {
        requireProject(deps);
        return deps.guards.get();
      }),
    'admin-guards:save': (guards: Parameters<AdminGuardsService['save']>[0]) =>
      toResult(async () => {
        requireProject(deps);
        const saved = deps.guards.save(guards);
        await deps.audit.appendBestEffort({
          action: 'guards.updated',
          detail:
            `Admin guards saved: ${saved.allowedOrgs.length} allowed org(s), ` +
            `production guard ${saved.prodGuard ? 'on' : 'off'}, ` +
            `destructive block in production ${saved.blockDestructiveInProd ? 'on' : 'off'}.`,
          entityType: 'member',
          entityId: 'admin-guards',
        });
        return saved;
      }),
    'jira:config-get': () =>
      toResult(() => {
        requireProject(deps);
        return deps.jira.get();
      }),
    'jira:config-save': (config: JiraConfigInput) =>
      toResult(async () => {
        requireProject(deps);
        const saved = await deps.jira.save(config);
        await deps.audit.appendBestEffort({
          action: 'jira.configured',
          detail: `Jira configuration saved for project ${saved.projectKey} at ${saved.baseUrl}.`,
          entityType: 'member',
          entityId: 'jira',
        });
        return saved;
      }),
    'jira:test-connection': (config?: JiraConfigInput) =>
      toResult(async () => {
        requireProject(deps);
        const result = await deps.jira.testConnection(config);
        await deps.audit.appendBestEffort({
          action: 'jira.connectionTested',
          detail: `Jira connection tested as ${result.account}.`,
          entityType: 'member',
          entityId: 'jira',
        });
        return result;
      }),
    'debug:start': (request: DebugStartRequest) =>
      toResult(async () => {
        requireProject(deps);
        await enforceRunGuards(deps, [request?.testCase], {
          ...(request?.confirmProduction ? { confirmProduction: true } : {}),
          action: request?.mode === 'builder' ? 'run the builder session' : 'debug tests',
        });
        const state = await deps.runner.startDebug(request);
        await deps.audit.appendBestEffort({
          action: 'run.started',
          detail: `${state.mode === 'builder' ? 'Builder' : 'Debug'} session started for "${request.testCase.name}".`,
          entityType: 'run',
          entityId: state.sessionId,
          ...(deps.activeTarget()?.instanceUrl
            ? { org: deps.activeTarget()?.instanceUrl as string }
            : {}),
        });
        return withScreenshotData(state);
      }),
    'builder:start': (request: DebugStartRequest) =>
      handlers['debug:start']({ ...request, mode: 'builder' } as never),
    'debug:step-forward': (sessionId?: string) =>
      toResult(() => withScreenshotData(deps.runner.debugStepForward(sessionId))),
    'debug:step-back': (sessionId?: string) =>
      toResult(async () => withScreenshotData(await deps.runner.debugStepBack(sessionId))),
    'debug:pause': (sessionId?: string) =>
      toResult(() => withScreenshotData(deps.runner.debugPause(sessionId))),
    'debug:resume': (sessionId?: string) =>
      toResult(() => withScreenshotData(deps.runner.debugResume(sessionId))),
    'debug:abort': (sessionId?: string) =>
      toResult(() => withScreenshotData(deps.runner.debugAbort(sessionId))),
    'debug:state': (sessionId?: string) =>
      toResult(() => {
        const state = deps.runner.debugState(sessionId);
        return state ? withScreenshotData(state) : null;
      }),
    'runner:run-across-connections': (request: MultiOrgRunRequest) =>
      toResult(async () => {
        requireProject(deps);
        // Guard every target before any org is touched; one
        // production confirmation covers the whole request.
        let confirmed = Boolean(request?.confirmProduction);
        const destructive = destructiveSteps(request?.testCase).length > 0;
        for (const target of request?.targets ?? []) {
          const guardTarget = target.personaId
            ? deps.personaTarget(target.personaId)
            : deps.activeTarget();
          if (!guardTarget) continue;
          await deps.guards.enforce(
            { ...guardTarget, name: target.name },
            {
              action: 'run tests',
              destructive,
              ...(confirmed ? { confirmProduction: true } : {}),
              confirm: async (t, action) => {
                const ok = await deps.confirmProduction(t, action);
                if (ok) confirmed = true;
                return ok;
              },
            },
          );
        }
        const result = await deps.runner.runAcrossConnections(request);
        await deps.audit.appendBestEffort({
          action: 'run.multiOrgFinished',
          detail:
            `Multi-org run of "${result.testName}" ${result.status}: ` +
            `${result.summary.passed}/${result.summary.executed} connection(s) passed ` +
            `(${result.results.map((entry) => entry.connection).join(', ')}).`,
          entityType: 'run',
          entityId: result.testName,
        });
        return withScreenshotData(result);
      }),
    'runner:export-pdf-report': (runId: string) =>
      toResult(async () => {
        const record = deps.runner.history().find((entry) => entry.id === runId);
        if (!record) throw new Error('That run is no longer in the history.');
        const defaultFileName =
          `${record.testName.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-report.pdf`;
        const filePath = deps.showSavePdf
          ? await deps.showSavePdf(defaultFileName)
          : await defaultShowSavePdf(defaultFileName);
        if (!filePath) return null;
        const pdf = await deps.runner.reportPdf(record);
        (deps.writeFile ?? ((file, data) => fs.writeFileSync(file, data)))(filePath, pdf);
        await deps.audit.appendBestEffort({
          action: 'run.reportExported',
          detail: `PDF report exported for run "${record.testName}" (${record.status}).`,
          entityType: 'run',
          entityId: record.id,
          ...(record.instanceUrl ? { org: record.instanceUrl } : {}),
        });
        return { path: filePath };
      }),
  };
  return handlers;
}

async function defaultShowSavePdf(defaultFileName: string): Promise<string | null> {
  const result = await dialog.showSaveDialog({
    title: 'Export PDF report',
    defaultPath: defaultFileName,
    filters: [{ name: 'PDF report', extensions: ['pdf'] }],
  });
  return result.canceled || !result.filePath ? null : result.filePath;
}

export function registerWave2aIpc(
  deps: Wave2aDeps,
  ipc: Pick<typeof ipcMain, 'handle'> = ipcMain,
): void {
  for (const [channel, handler] of Object.entries(createWave2aHandlers(deps))) {
    ipc.handle(channel, (_event, ...args: unknown[]) =>
      (handler as (...a: unknown[]) => Promise<IpcResult<unknown>>)(...args),
    );
  }
}
