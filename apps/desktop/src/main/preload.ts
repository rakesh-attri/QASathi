import { contextBridge, ipcRenderer } from 'electron';

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
}

export interface OrgSaathiBridge {
  getAppInfo(): Promise<AppInfo>;
}

const bridge: OrgSaathiBridge = {
  getAppInfo: () => ipcRenderer.invoke('app:get-info') as Promise<AppInfo>,
};

contextBridge.exposeInMainWorld('orgsaathi', bridge);
