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
}

type RunEvent =
  | { type: 'started'; runId: string; testName: string; totalSteps: number }
  | { type: 'step'; runId: string; result: RunStepResult }
  | { type: 'paused'; runId: string; reason: 'error' | 'breakpoint'; result: RunStepResult }
  | { type: 'finished'; runId: string; record: RunRecord }
  | { type: 'failed'; runId: string; error: string };

interface OrgSaathiBridge {
  getAppInfo(): Promise<{ name: string; version: string; platform: string }>;
  salesforceConnect(options: {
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
  stopCapture(): Promise<{ ok: boolean }>;
  onCaptureSnapshot(callback: (snapshot: unknown) => void): () => void;
  testManagementLoad(): Promise<IpcResult<unknown>>;
  testManagementSave(state: unknown): Promise<IpcResult<{ saved: boolean }>>;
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

interface Window {
  orgsaathi?: OrgSaathiBridge;
}
