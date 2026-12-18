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
}

export type RunEvent =
  | { type: 'started'; runId: string; testName: string; totalSteps: number }
  | { type: 'step'; runId: string; result: RunStepResult }
  | { type: 'paused'; runId: string; reason: 'error' | 'breakpoint'; result: RunStepResult }
  | { type: 'finished'; runId: string; record: RunRecord }
  | { type: 'failed'; runId: string; error: string };

export interface OrgSaathiBridge {
  getAppInfo(): Promise<AppInfo>;
  /** Start OAuth PKCE sign-in in the system browser. No password ever reaches OrgSaathi. */
  salesforceConnect(options: {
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
  stopCapture(): Promise<{ ok: boolean }>;
  /** Subscribe to field snapshots captured in the embedded browser. */
  onCaptureSnapshot(callback: (snapshot: unknown) => void): () => void;
  /** Test Management state, persisted as JSON in userData by main. */
  testManagementLoad(): Promise<IpcResult<unknown>>;
  testManagementSave(state: unknown): Promise<IpcResult<{ saved: boolean }>>;
  /** Live Runner: start a run, abort, decide a pause, history, report export. */
  runnerStart(request: {
    testCase: unknown;
    pauseOnError?: boolean;
    breakpointStepIds?: string[];
  }): Promise<IpcResult<RunRecord>>;
  runnerAbort(): Promise<IpcResult<{ aborted: boolean }>>;
  runnerDecide(decision: 'continue' | 'abort'): Promise<IpcResult<{ decided: boolean }>>;
  runnerHistory(): Promise<IpcResult<RunRecord[]>>;
  runnerExportReport(runId: string): Promise<IpcResult<{ path: string } | null>>;
  onRunEvent(callback: (event: RunEvent) => void): () => void;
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
  runnerAbort: () =>
    ipcRenderer.invoke('runner:abort') as Promise<IpcResult<{ aborted: boolean }>>,
  runnerDecide: (decision) =>
    ipcRenderer.invoke('runner:decide', decision) as Promise<IpcResult<{ decided: boolean }>>,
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
};

contextBridge.exposeInMainWorld('orgsaathi', bridge);
