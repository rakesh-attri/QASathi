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
}

interface Window {
  orgsaathi?: OrgSaathiBridge;
}
