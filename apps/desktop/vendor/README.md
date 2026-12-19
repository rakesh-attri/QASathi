# Optional bundled binaries

Drop a platform ffmpeg build into `vendor/ffmpeg/` (for Windows:
`vendor/ffmpeg/ffmpeg.exe`) before packaging and electron-builder
ships it through `extraResources` as `resources/ffmpeg/ffmpeg[.exe]`.
The Runner resolves it automatically (see `resolveFfmpegPath` in
`src/main/services/runner-service.ts`); `ORGSAATHI_FFMPEG_PATH`
overrides it, and without a bundle the Runner falls back to ffmpeg
on PATH, keeping captured video frames with a warning when ffmpeg is
missing. The folder is intentionally empty in git: no binary is
committed, and packaging succeeds with or without it.

No Playwright Chromium bundle is needed for the desktop app: desktop
runs drive Electron's embedded browser. The Chromium
`executablePath` / `ORGSAATHI_CHROMIUM_PATH` configuration in the
playwright-driver package serves the CLI, not the desktop Runner.
