import { app } from 'electron';

/**
 * Auto-update via electron-updater against GitHub Releases.
 *
 * Guarded so development builds never crash or phone home:
 * - Only packaged builds check for updates (app.isPackaged).
 * - ORGSAATHI_DISABLE_UPDATES=1 turns checks off entirely.
 * - ORGSAATHI_UPDATE_CHANNEL=beta opts into the beta channel;
 *   anything else stays on stable.
 * - Every failure is swallowed with a console warning; a failed
 *   update check must never block startup.
 *
 * The publish target (GitHub owner/repo) lives in the electron-builder
 * "publish" config in package.json and is baked into app-update.yml
 * at packaging time. Version comes from package.json via app.getVersion().
 */
export function initAutoUpdate(): void {
  if (!app.isPackaged) return;
  if (process.env.ORGSAATHI_DISABLE_UPDATES === '1') return;

  // Dynamic import keeps electron-updater out of the dev startup path
  // and avoids loading it where no update metadata exists.
  void import('electron-updater')
    .then(({ autoUpdater }) => {
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.allowPrerelease =
        process.env.ORGSAATHI_UPDATE_CHANNEL === 'beta';
      autoUpdater.on('error', (error) => {
        console.warn('[OrgSaathi] update check failed:', error.message);
      });
      autoUpdater.on('update-available', (info) => {
        console.info(
          `[OrgSaathi] update ${info.version} available (current ${app.getVersion()})`,
        );
      });
      return autoUpdater.checkForUpdatesAndNotify();
    })
    .catch((error: unknown) => {
      console.warn(
        '[OrgSaathi] auto-update unavailable:',
        error instanceof Error ? error.message : String(error),
      );
    });
}
