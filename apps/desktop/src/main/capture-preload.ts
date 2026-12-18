import { ipcRenderer } from 'electron';

// Runs inside the embedded Step Builder browser. The collector script
// posts snapshots with window.postMessage and a CustomEvent; forward
// them to the main process, which relays them to the Studio renderer.
const MESSAGE_TYPE = 'orgsaathi:capture';

window.addEventListener('message', (event: MessageEvent) => {
  const data = event.data as { type?: string; snapshot?: unknown } | null;
  if (data && data.type === MESSAGE_TYPE && data.snapshot) {
    ipcRenderer.send('capture:snapshot', data.snapshot);
  }
});

window.addEventListener(MESSAGE_TYPE, (event: Event) => {
  const detail = (event as CustomEvent<unknown>).detail;
  if (detail) ipcRenderer.send('capture:snapshot', detail);
});
