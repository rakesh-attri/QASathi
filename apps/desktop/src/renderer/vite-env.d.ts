/// <reference types="vite/client" />

type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

interface SalesforceConnectionStatus {
  connected: boolean;
  instanceUrl?: string;
  environment?: 'production' | 'sandbox';
  refreshTokenStored: 'safe-storage' | 'memory-only' | 'none';
  warning?: string;
}

interface MetadataStatus {
  phase: 'idle' | 'fetching' | 'ready' | 'error';
  instanceUrl?: string;
  apiVersion: string;
  fetched: number;
  total: number;
  objectCount: number;
  fieldCount: number;
  fetchedAt?: string;
  stale: boolean;
  failures: string[];
  error?: string;
}

interface MetadataFieldPayload {
  apiName: string;
  label: string;
  type: string;
  picklistValues: string[];
  required: boolean;
  updateable: boolean;
  createable: boolean;
  referenceTo: string[];
}

interface MetadataObjectPayload {
  apiName: string;
  label: string;
  custom: boolean;
  fields: MetadataFieldPayload[];
}

interface MetadataPayload {
  status: MetadataStatus;
  objects: MetadataObjectPayload[];
}


interface RunStepResult {
  stepId: string;
  path: string;
  type: string;
  label: string;
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  error?: string;
  explanation?: string;
  screenshot?: string;
  /** Why no screenshot is attached when one was expected (failure capture). */
  screenshotError?: string;
  screenshotDataUrl?: string;
}

interface RunRecord {
  id: string;
  testName: string;
  status: 'passed' | 'failed' | 'aborted';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  summary: { total: number; passed: number; failed: number; skipped: number };
  results: RunStepResult[];
  instanceUrl?: string;
  videoPath?: string;
  videoWarning?: string;
  framesPath?: string;
  attempts?: number;
  flaky?: boolean;
  attemptStatuses?: Array<'passed' | 'failed' | 'aborted'>;
  screenshotWarning?: string;
  connection?: string;
  mode?: 'run' | 'debug' | 'builder';
  /** file:// URL for the run video, added by main for the player. */
  videoFileUrl?: string;
}

type RunEvent =
  | { type: 'started'; runId: string; testName: string; totalSteps: number }
  | { type: 'step'; runId: string; result: RunStepResult }
  | { type: 'paused'; runId: string; reason: 'error' | 'breakpoint'; result: RunStepResult }
  | { type: 'retry'; runId: string; testName: string; attempt: number; maxAttempts: number }
  | { type: 'finished'; runId: string; record: RunRecord }
  | { type: 'failed'; runId: string; error: string };


interface RecentProject {
  name: string;
  path: string;
  lastOpenedAt: string;
}

interface WorkspaceState {
  open: { name: string; path: string } | null;
  recents: RecentProject[];
  defaultProjectsDir: string;
}

interface AppSettings {
  density: 'comfortable' | 'compact';
  defaultEnvironment: 'production' | 'sandbox';
  defaultConnectionName: string;
  runner: {
    pauseOnError: boolean;
    screenshotOnFailure: boolean;
    recordVideo: boolean;
    screenshotEveryStep: boolean;
    concurrency: number;
    retryCount: number;
  };
}

interface EnvironmentProfile {
  id: string;
  name: string;
  connection: string;
  variables: Record<string, string>;
}

interface ProfilesState {
  profiles: EnvironmentProfile[];
  activeId: string | null;
}

interface PersonaSummary {
  id: string;
  name: string;
  environment: 'production' | 'sandbox';
  instanceUrl?: string;
  active: boolean;
  tokenStored: 'safe-storage' | 'memory-only' | 'none';
}


interface DataFactoryRecord {
  id: string;
  object: string;
  name?: string;
  tag: string;
  createdAt: string;
}

interface DataFactoryGenerateRequest {
  object: string;
  count: number;
  tag: string;
  /** Field API name -> value; "{n}" is replaced with the 1-based row number. */
  fields: Record<string, string>;
}

interface AuditLogEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  detail: string;
  org?: string;
}

interface AdminGuards {
  /** Instance URLs the Runner may connect to. Empty = no restriction. */
  allowedOrgs: string[];
  /** When on, production orgs need explicit confirmation (native dialog in main). */
  prodGuard: boolean;
  /** When on, destructive steps (delete) are blocked in production. */
  blockDestructiveInProd: boolean;
}

interface JiraConfigState {
  baseUrl: string;
  email: string;
  projectKey: string;
  /** True when an API token is stored in secure storage. Token is never returned. */
  tokenSet: boolean;
}

type DebugMode = 'debug' | 'builder';

interface DebugSessionState {
  sessionId: string;
  mode: DebugMode;
  status: 'idle' | 'running' | 'paused' | 'finished';
  pauseReason?: 'step' | 'breakpoint' | 'error';
  currentStep?: {
    index: number;
    path: string;
    stepId: string;
    type: string;
    label: string;
    variables: Record<string, string>;
  };
  lastResult?: RunStepResult;
  results: RunStepResult[];
  variables: Record<string, string>;
  attempt: number;
  replayWarning?: string;
  error?: string;
  record?: RunRecord;
}

interface MultiOrgTargetRequest {
  personaId?: string;
  name: string;
  variables?: Record<string, string>;
}

interface MultiOrgRunResult {
  testName: string;
  status: 'passed' | 'failed';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  parallel: boolean;
  summary: {
    connections: number;
    executed: number;
    passed: number;
    failed: number;
    steps: { total: number; passed: number; failed: number; skipped: number };
  };
  results: Array<{
    connection: string;
    personaId?: string;
    instanceUrl?: string;
    record: RunRecord;
  }>;
}

interface ProjectTreeNode {
  path: string;
  label: string;
  kind: 'folder' | 'test';
  badge?: string;
  invalid?: boolean;
  children?: ProjectTreeNode[];
}

interface OrgSaathiBridge {
  getAppInfo(): Promise<{ name: string; version: string; platform: string }>;
  salesforceConnect(options: {
    name?: string;
    clientId: string;
    environment: 'production' | 'sandbox';
    redirectUri?: string;
    /** True when the user already confirmed connecting to production. */
    confirmProduction?: boolean;
  }): Promise<IpcResult<SalesforceConnectionStatus>>;
  salesforceStatus(): Promise<IpcResult<SalesforceConnectionStatus>>;
  /** Cancel an in-flight sign-in and release the callback port. */
  salesforceCancelConnect(): Promise<IpcResult<SalesforceConnectionStatus>>;
  salesforceDisconnect(): Promise<IpcResult<SalesforceConnectionStatus>>;
  salesforceDescribeObject(objectApiName: string): Promise<IpcResult<unknown>>;
  metadataStatus(): Promise<IpcResult<MetadataStatus>>;
  metadataGet(): Promise<IpcResult<MetadataPayload>>;
  metadataRefresh(): Promise<IpcResult<MetadataStatus>>;
  onMetadataProgress(callback: (status: MetadataStatus) => void): () => void;
  projectOpen(): Promise<IpcResult<{ path: string; testCase: unknown } | null>>;
  projectSave(
    testCase: unknown,
    path?: string,
  ): Promise<IpcResult<{ path: string } | null>>;
  startCapture(url: string): Promise<{ ok: boolean }>;
  openCaptureOrg(targetPath?: string): Promise<IpcResult<{ opened: boolean }>>;
  stopCapture(): Promise<{ ok: boolean }>;
  onCaptureSnapshot(callback: (snapshot: unknown) => void): () => void;
  onCapturePageContext(callback: (pageContext: unknown) => void): () => void;
  onRecordClick(callback: (detail: unknown) => void): () => void;
  capturePing(): Promise<IpcResult<{ active: boolean }>>;
  captureReload(): Promise<IpcResult<{ reloaded: boolean }>>;
  captureSetRecord(on: boolean): Promise<IpcResult<{ recording: boolean }>>;
  testManagementLoad(): Promise<IpcResult<unknown>>;
  testManagementSave(state: unknown): Promise<IpcResult<{ saved: boolean }>>;
  runnerStart(request: {
    testCase: unknown;
    pauseOnError?: boolean;
    breakpointStepIds?: string[];
    variables?: Record<string, string>;
    recordVideo?: boolean;
    screenshotOnFailure?: boolean;
    screenshotEveryStep?: boolean;
    retryCount?: number;
    confirmProduction?: boolean;
  }): Promise<IpcResult<RunRecord>>;
  runnerStartMany(
    requests: Array<{
      testCase: unknown;
      pauseOnError?: boolean;
      breakpointStepIds?: string[];
      variables?: Record<string, string>;
      recordVideo?: boolean;
      screenshotOnFailure?: boolean;
      screenshotEveryStep?: boolean;
      retryCount?: number;
      confirmProduction?: boolean;
    }>,
    options?: { concurrency?: number },
  ): Promise<IpcResult<RunRecord[]>>;
  runnerAbort(runId?: string): Promise<IpcResult<{ aborted: boolean }>>;
  runnerDecide(
    decision: 'continue' | 'abort',
    runId?: string,
  ): Promise<IpcResult<{ decided: boolean }>>;
  /** Save a captured field to page-objects.json in the project root. */
  pageObjectSaveField(
    snapshot: unknown,
    resolution: unknown,
  ): Promise<
    IpcResult<{ path: string; screenName: string; fieldName: string; label: string }>
  >;
  runnerHistory(): Promise<IpcResult<RunRecord[]>>;
  runnerExportReport(runId: string, format?: 'html' | 'pdf'): Promise<IpcResult<{ path: string } | null>>;
  onRunEvent(callback: (event: RunEvent) => void): () => void;
  /** Project-first workspace: no project open means Projects home. */
  workspaceState(): Promise<IpcResult<WorkspaceState>>;
  workspaceCreate(options: { name: string; folder?: string }): Promise<IpcResult<WorkspaceState>>;
  workspaceOpen(folder?: string): Promise<IpcResult<WorkspaceState>>;
  workspaceClose(): Promise<IpcResult<WorkspaceState>>;
  workspaceRename(name: string): Promise<IpcResult<WorkspaceState>>;
  workspaceRemoveRecent(path: string): Promise<IpcResult<WorkspaceState>>;
  workspacePickFolder(): Promise<IpcResult<string | null>>;
  settingsGet(): Promise<IpcResult<AppSettings>>;
  settingsUpdate(patch: Partial<AppSettings>): Promise<IpcResult<AppSettings>>;
  profilesList(): Promise<IpcResult<ProfilesState>>;
  profilesSave(profile: EnvironmentProfile): Promise<IpcResult<ProfilesState>>;
  profilesRemove(id: string): Promise<IpcResult<ProfilesState>>;
  profilesSetActive(id: string): Promise<IpcResult<ProfilesState>>;
  personasList(): Promise<IpcResult<PersonaSummary[]>>;
  personasActivate(id: string): Promise<IpcResult<{ personas: PersonaSummary[]; status: SalesforceConnectionStatus }>>;
  personasRemove(id: string): Promise<IpcResult<PersonaSummary[]>>;
  treeList(): Promise<IpcResult<{ root: string; nodes: ProjectTreeNode[] }>>;
  treeRead(path: string): Promise<IpcResult<{ path: string; testCase: unknown }>>;
  treeCreateTest(folder: string, name: string, connection: string, salesforceApp?: string): Promise<IpcResult<ProjectTreeNode[]>>;
  treeCreateFolder(parent: string, name: string): Promise<IpcResult<ProjectTreeNode[]>>;
  treeRename(path: string, newName: string): Promise<IpcResult<ProjectTreeNode[]>>;
  treeDuplicate(path: string): Promise<IpcResult<ProjectTreeNode[]>>;
  treeRemove(path: string): Promise<IpcResult<ProjectTreeNode[]>>;
/** Data Factory: generate/list/clean up tagged records in the connected org. */
  dataFactoryGenerate(request: DataFactoryGenerateRequest): Promise<IpcResult<DataFactoryRecord[]>>;
  dataFactoryList(tag?: string): Promise<IpcResult<DataFactoryRecord[]>>;
  dataFactoryCleanup(tag: string): Promise<IpcResult<{ deleted: number; failed: string[] }>>;
  /** Project audit log, newest first. */
  auditLogList(options?: { limit?: number }): Promise<IpcResult<AuditLogEntry[]>>;
  adminGuardsGet(): Promise<IpcResult<AdminGuards>>;
  adminGuardsSave(guards: AdminGuards): Promise<IpcResult<AdminGuards>>;
  jiraConfigGet(): Promise<IpcResult<JiraConfigState | null>>;
  jiraConfigSave(config: {
    baseUrl: string;
    email: string;
    projectKey: string;
    /** Omit to keep the stored token. Stored in secure storage, never in project files. */
    apiToken?: string;
  }): Promise<IpcResult<JiraConfigState>>;
  jiraConfigTestConnection(config?: {
    baseUrl: string;
    email: string;
    projectKey: string;
    apiToken?: string;
  }): Promise<IpcResult<{ account: string; projectName?: string }>>;
  /** Debug/Builder interactive sessions. State streams on onDebugState. */
  debugStart(request: {
    testCase: unknown;
    mode?: DebugMode;
    breakpointStepIds?: string[];
    variables?: Record<string, string>;
    screenshotOnFailure?: boolean;
    screenshotEveryStep?: boolean;
    confirmProduction?: boolean;
  }): Promise<IpcResult<DebugSessionState>>;
  builderStart(request: {
    testCase: unknown;
    breakpointStepIds?: string[];
    variables?: Record<string, string>;
    screenshotOnFailure?: boolean;
    confirmProduction?: boolean;
  }): Promise<IpcResult<DebugSessionState>>;
  debugStepForward(sessionId?: string): Promise<IpcResult<DebugSessionState>>;
  debugStepBack(sessionId?: string): Promise<IpcResult<DebugSessionState>>;
  debugPause(sessionId?: string): Promise<IpcResult<DebugSessionState>>;
  debugResume(sessionId?: string): Promise<IpcResult<DebugSessionState>>;
  debugAbort(sessionId?: string): Promise<IpcResult<DebugSessionState>>;
  debugState(sessionId?: string): Promise<IpcResult<DebugSessionState | null>>;
  onDebugState(callback: (state: DebugSessionState) => void): () => void;
  /** Run one test across several connections; results separated per connection. */
  runnerRunAcrossConnections(request: {
    testCase: unknown;
    targets: MultiOrgTargetRequest[];
    variables?: Record<string, string>;
    parallel?: boolean;
    concurrency?: number;
    stopOnFailure?: boolean;
    screenshotOnFailure?: boolean;
    screenshotEveryStep?: boolean;
    confirmProduction?: boolean;
  }): Promise<IpcResult<MultiOrgRunResult>>;
  /** Export a run report as PDF (save dialog in main). Null means cancelled. */
  runnerExportPdfReport(runId: string): Promise<IpcResult<{ path: string } | null>>;
  /** Git sharing for the open project folder. */
  gitStatus(): Promise<IpcResult<GitStatusView>>;
  gitInit(): Promise<IpcResult<GitInitResult>>;
  gitCommit(message: string): Promise<IpcResult<GitCommitResult>>;
  gitLog(limit?: number): Promise<IpcResult<GitLogEntry[]>>;
  gitPull(): Promise<IpcResult<GitSyncResult>>;
  gitPush(): Promise<IpcResult<GitSyncResult>>;
  gitAddRemote(url: string): Promise<IpcResult<GitStatusView>>;
}

interface GitStatusView {
  isRepo: boolean;
  dir: string;
  branch?: string;
  head?: string;
  clean: boolean;
  changedFiles: Array<{ path: string; status: string }>;
  ahead?: number;
  behind?: number;
  /** Origin remote URL, credentials redacted. */
  remoteUrl?: string;
}

interface GitInitResult {
  status: GitStatusView;
  created: boolean;
  gitignoreWritten: boolean;
}

interface GitCommitResult {
  commit: string;
  summary: string;
  committedFiles: string[];
  status: GitStatusView;
}

interface GitSyncResult {
  summary: string;
  updated?: boolean;
  status: GitStatusView;
}

interface GitLogEntry {
  hash: string;
  subject: string;
  author: string;
  date: string;
}

interface Window {
  orgsaathi?: OrgSaathiBridge;
}
