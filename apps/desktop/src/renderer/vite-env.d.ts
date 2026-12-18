/// <reference types="vite/client" />

type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

interface SalesforceConnectionStatus {
  connected: boolean;
  instanceUrl?: string;
  environment?: 'production' | 'sandbox';
  refreshTokenStored: 'safe-storage' | 'memory-only' | 'none';
  warning?: string;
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
  projectOpen(): Promise<IpcResult<{ path: string; testCase: unknown } | null>>;
  projectSave(
    testCase: unknown,
    path?: string,
  ): Promise<IpcResult<{ path: string } | null>>;
  startCapture(url: string): Promise<{ ok: boolean }>;
  stopCapture(): Promise<{ ok: boolean }>;
  onCaptureSnapshot(callback: (snapshot: unknown) => void): () => void;
}

interface Window {
  orgsaathi?: OrgSaathiBridge;
}
