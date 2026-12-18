/// <reference types="vite/client" />

interface OrgSaathiBridge {
  getAppInfo(): Promise<{ name: string; version: string; platform: string }>;
}

interface Window {
  orgsaathi?: OrgSaathiBridge;
}
