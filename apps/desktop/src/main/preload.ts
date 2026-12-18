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

export interface OpenedProject {
  path: string;
  testCase: unknown;
}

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
  /** Open/save a test case JSON file through native dialogs. Null value means cancelled. */
  projectOpen(): Promise<IpcResult<OpenedProject | null>>;
  projectSave(testCase: unknown, path?: string): Promise<IpcResult<{ path: string } | null>>;
  /** Open the embedded Step Builder browser on a URL. */
  startCapture(url: string): Promise<{ ok: boolean }>;
  stopCapture(): Promise<{ ok: boolean }>;
  /** Subscribe to field snapshots captured in the embedded browser. */
  onCaptureSnapshot(callback: (snapshot: unknown) => void): () => void;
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
};

contextBridge.exposeInMainWorld('orgsaathi', bridge);
