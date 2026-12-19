import { contextBridge, ipcRenderer } from 'electron';

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
}

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface SalesforceConnectionStatus {
  connected: boolean;
  instanceUrl?: string;
  environment?: 'production' | 'sandbox';
  refreshTokenStored: 'safe-storage' | 'memory-only' | 'none';
  warning?: string;
}

export interface MetadataStatus {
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

export interface MetadataFieldPayload {
  apiName: string;
  label: string;
  type: string;
  picklistValues: string[];
  required: boolean;
  updateable: boolean;
  createable: boolean;
  referenceTo: string[];
}

export interface MetadataObjectPayload {
  apiName: string;
  label: string;
  custom: boolean;
  fields: MetadataFieldPayload[];
}

export interface MetadataPayload {
  status: MetadataStatus;
  objects: MetadataObjectPayload[];
}

export interface OpenedProject {
  path: string;
  testCase: unknown;
}


export interface RunStepResult {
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

export interface RunRecord {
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

export type RunEvent =
  | { type: 'started'; runId: string; testName: string; totalSteps: number }
  | { type: 'step'; runId: string; result: RunStepResult }
  | { type: 'paused'; runId: string; reason: 'error' | 'breakpoint'; result: RunStepResult }
  | { type: 'retry'; runId: string; testName: string; attempt: number; maxAttempts: number }
  | { type: 'finished'; runId: string; record: RunRecord }
  | { type: 'failed'; runId: string; error: string };


export interface RecentProject {
  name: string;
  path: string;
  lastOpenedAt: string;
}

export interface WorkspaceState {
  open: { name: string; path: string } | null;
  recents: RecentProject[];
  defaultProjectsDir: string;
}

export interface AppSettings {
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

export interface EnvironmentProfile {
  id: string;
  name: string;
  connection: string;
  variables: Record<string, string>;
}

export interface ProfilesState {
  profiles: EnvironmentProfile[];
  activeId: string | null;
}

export interface PersonaSummary {
  id: string;
  name: string;
  environment: 'production' | 'sandbox';
  instanceUrl?: string;
  active: boolean;
  tokenStored: 'safe-storage' | 'memory-only' | 'none';
}

export interface ProjectTreeNode {
  path: string;
  label: string;
  kind: 'folder' | 'test';
  badge?: string;
  invalid?: boolean;
  children?: ProjectTreeNode[];
}

export interface OrgSaathiBridge {
  getAppInfo(): Promise<AppInfo>;
  /** Start OAuth PKCE sign-in in the system browser. No password ever reaches OrgSaathi. */
  salesforceConnect(options: {
    name?: string;
    clientId: string;
    environment: 'production' | 'sandbox';
    redirectUri?: string;
  }): Promise<IpcResult<SalesforceConnectionStatus>>;
  salesforceStatus(): Promise<IpcResult<SalesforceConnectionStatus>>;
  salesforceDisconnect(): Promise<IpcResult<SalesforceConnectionStatus>>;
  salesforceDescribeObject(objectApiName: string): Promise<IpcResult<unknown>>;
  /** Org metadata: auto-fetched after connect, cached on disk per org. */
  metadataStatus(): Promise<IpcResult<MetadataStatus>>;
  metadataGet(): Promise<IpcResult<MetadataPayload>>;
  metadataRefresh(): Promise<IpcResult<MetadataStatus>>;
  onMetadataProgress(callback: (status: MetadataStatus) => void): () => void;
  /** Open/save a test case JSON file through native dialogs. Null value means cancelled. */
  projectOpen(): Promise<IpcResult<OpenedProject | null>>;
  projectSave(testCase: unknown, path?: string): Promise<IpcResult<{ path: string } | null>>;
  /** Open the embedded Step Builder browser on a URL. */
  startCapture(url: string): Promise<{ ok: boolean }>;
  /** Open the connected org in the embedded Step Builder browser. */
  openCaptureOrg(targetPath?: string): Promise<IpcResult<{ opened: boolean }>>;
  stopCapture(): Promise<{ ok: boolean }>;
  /** Subscribe to field snapshots captured in the embedded browser. */
  onCaptureSnapshot(callback: (snapshot: unknown) => void): () => void;
  /** Test Management state, persisted in the open project's orgsaathi.project.json. */
  testManagementLoad(): Promise<IpcResult<unknown>>;
  testManagementSave(state: unknown): Promise<IpcResult<{ saved: boolean }>>;
  /** Live Runner: start a run, abort, decide a pause, history, report export. */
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

const bridge: OrgSaathiBridge = {
  getAppInfo: () => ipcRenderer.invoke('app:get-info') as Promise<AppInfo>,
  salesforceConnect: (options) =>
    ipcRenderer.invoke('salesforce:connect', options) as Promise<
      IpcResult<SalesforceConnectionStatus>
    >,
  salesforceStatus: () =>
    ipcRenderer.invoke('salesforce:status') as Promise<IpcResult<SalesforceConnectionStatus>>,
  salesforceDisconnect: () =>
    ipcRenderer.invoke('salesforce:disconnect') as Promise<IpcResult<SalesforceConnectionStatus>>,
  salesforceDescribeObject: (objectApiName) =>
    ipcRenderer.invoke('salesforce:describe-object', objectApiName) as Promise<IpcResult<unknown>>,
  metadataStatus: () =>
    ipcRenderer.invoke('metadata:status') as Promise<IpcResult<MetadataStatus>>,
  metadataGet: () =>
    ipcRenderer.invoke('metadata:get') as Promise<IpcResult<MetadataPayload>>,
  metadataRefresh: () =>
    ipcRenderer.invoke('metadata:refresh') as Promise<IpcResult<MetadataStatus>>,
  onMetadataProgress: (callback: (status: MetadataStatus) => void) => {
    const listener = (_event: unknown, status: MetadataStatus) => callback(status);
    ipcRenderer.on('metadata:progress', listener);
    return () => ipcRenderer.removeListener('metadata:progress', listener);
  },
  projectOpen: () =>
    ipcRenderer.invoke('project:open') as Promise<IpcResult<OpenedProject | null>>,
  projectSave: (testCase, path) =>
    ipcRenderer.invoke('project:save', testCase, path) as Promise<
      IpcResult<{ path: string } | null>
    >,
  startCapture: (url: string) =>
    ipcRenderer.invoke('capture:start', url) as Promise<{ ok: boolean }>,
  stopCapture: () => ipcRenderer.invoke('capture:stop') as Promise<{ ok: boolean }>,
  openCaptureOrg: (targetPath) =>
    ipcRenderer.invoke('capture:open-org', targetPath) as Promise<IpcResult<{ opened: boolean }>>,
  onCaptureSnapshot: (callback: (snapshot: unknown) => void) => {
    const listener = (_event: unknown, snapshot: unknown) => callback(snapshot);
    ipcRenderer.on('capture:snapshot', listener);
    return () => ipcRenderer.removeListener('capture:snapshot', listener);
  },
  testManagementLoad: () =>
    ipcRenderer.invoke('test-management:load') as Promise<IpcResult<unknown>>,
  testManagementSave: (state: unknown) =>
    ipcRenderer.invoke('test-management:save', state) as Promise<
      IpcResult<{ saved: boolean }>
    >,
  runnerStart: (request) =>
    ipcRenderer.invoke('runner:start', request) as Promise<IpcResult<RunRecord>>,
  runnerStartMany: (requests, options) =>
    ipcRenderer.invoke('runner:start-many', requests, options) as Promise<
      IpcResult<RunRecord[]>
    >,
  runnerAbort: (runId) =>
    ipcRenderer.invoke('runner:abort', runId) as Promise<IpcResult<{ aborted: boolean }>>,
  runnerDecide: (decision, runId) =>
    ipcRenderer.invoke('runner:decide', decision, runId) as Promise<
      IpcResult<{ decided: boolean }>
    >,
  pageObjectSaveField: (snapshot, resolution) =>
    ipcRenderer.invoke('page-objects:save-field', snapshot, resolution) as Promise<
      IpcResult<{ path: string; screenName: string; fieldName: string; label: string }>
    >,
  runnerHistory: () =>
    ipcRenderer.invoke('runner:history') as Promise<IpcResult<RunRecord[]>>,
  runnerExportReport: (runId) =>
    ipcRenderer.invoke('runner:export-report', runId) as Promise<
      IpcResult<{ path: string } | null>
    >,
  onRunEvent: (callback: (event: RunEvent) => void) => {
    const listener = (_event: unknown, runEvent: RunEvent) => callback(runEvent);
    ipcRenderer.on('runner:event', listener);
    return () => ipcRenderer.removeListener('runner:event', listener);
  },
  workspaceState: () => ipcRenderer.invoke('workspace:state') as Promise<IpcResult<WorkspaceState>>,
  workspaceCreate: (options) => ipcRenderer.invoke('workspace:create', options) as Promise<IpcResult<WorkspaceState>>,
  workspaceOpen: (folder) => ipcRenderer.invoke('workspace:open', folder) as Promise<IpcResult<WorkspaceState>>,
  workspaceClose: () => ipcRenderer.invoke('workspace:close') as Promise<IpcResult<WorkspaceState>>,
  workspaceRename: (name) => ipcRenderer.invoke('workspace:rename', name) as Promise<IpcResult<WorkspaceState>>,
  workspaceRemoveRecent: (path) => ipcRenderer.invoke('workspace:remove-recent', path) as Promise<IpcResult<WorkspaceState>>,
  workspacePickFolder: () => ipcRenderer.invoke('workspace:pick-folder') as Promise<IpcResult<string | null>>,
  settingsGet: () => ipcRenderer.invoke('settings:get') as Promise<IpcResult<AppSettings>>,
  settingsUpdate: (patch) => ipcRenderer.invoke('settings:update', patch) as Promise<IpcResult<AppSettings>>,
  profilesList: () => ipcRenderer.invoke('profiles:list') as Promise<IpcResult<ProfilesState>>,
  profilesSave: (profile) => ipcRenderer.invoke('profiles:save', profile) as Promise<IpcResult<ProfilesState>>,
  profilesRemove: (id) => ipcRenderer.invoke('profiles:remove', id) as Promise<IpcResult<ProfilesState>>,
  profilesSetActive: (id) => ipcRenderer.invoke('profiles:set-active', id) as Promise<IpcResult<ProfilesState>>,
  personasList: () => ipcRenderer.invoke('personas:list') as Promise<IpcResult<PersonaSummary[]>>,
  personasActivate: (id) => ipcRenderer.invoke('personas:activate', id) as Promise<IpcResult<{ personas: PersonaSummary[]; status: SalesforceConnectionStatus }>>,
  personasRemove: (id) => ipcRenderer.invoke('personas:remove', id) as Promise<IpcResult<PersonaSummary[]>>,
  treeList: () => ipcRenderer.invoke('tree:list') as Promise<IpcResult<{ root: string; nodes: ProjectTreeNode[] }>>,
  treeRead: (path) => ipcRenderer.invoke('tree:read', path) as Promise<IpcResult<{ path: string; testCase: unknown }>>,
  treeCreateTest: (folder, name, connection) => ipcRenderer.invoke('tree:create-test', folder, name, connection) as Promise<IpcResult<ProjectTreeNode[]>>,
  treeCreateFolder: (parent, name) => ipcRenderer.invoke('tree:create-folder', parent, name) as Promise<IpcResult<ProjectTreeNode[]>>,
  treeRename: (path, newName) => ipcRenderer.invoke('tree:rename', path, newName) as Promise<IpcResult<ProjectTreeNode[]>>,
  treeDuplicate: (path) => ipcRenderer.invoke('tree:duplicate', path) as Promise<IpcResult<ProjectTreeNode[]>>,
  treeRemove: (path) => ipcRenderer.invoke('tree:remove', path) as Promise<IpcResult<ProjectTreeNode[]>>,
};

contextBridge.exposeInMainWorld('orgsaathi', bridge);
