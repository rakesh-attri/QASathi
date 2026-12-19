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
  }): Promise<IpcResult<SalesforceConnectionStatus>>;
  salesforceStatus(): Promise<IpcResult<SalesforceConnectionStatus>>;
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
  runnerExportReport(runId: string): Promise<IpcResult<{ path: string } | null>>;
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
  treeCreateTest(folder: string, name: string, connection: string): Promise<IpcResult<ProjectTreeNode[]>>;
  treeCreateFolder(parent: string, name: string): Promise<IpcResult<ProjectTreeNode[]>>;
  treeRename(path: string, newName: string): Promise<IpcResult<ProjectTreeNode[]>>;
  treeDuplicate(path: string): Promise<IpcResult<ProjectTreeNode[]>>;
  treeRemove(path: string): Promise<IpcResult<ProjectTreeNode[]>>;
}

interface Window {
  orgsaathi?: OrgSaathiBridge;
}
