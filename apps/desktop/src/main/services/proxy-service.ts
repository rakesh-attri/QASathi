/**
 * Environment proxy support for the desktop app.
 *
 * Some environments (CI sandboxes, corporate networks) only allow
 * outbound traffic through an HTTP proxy advertised via the standard
 * `https_proxy` / `HTTPS_PROXY` environment variables, often with
 * username/password authentication. Chromium does not read those
 * variables by itself, so when they are present we configure the
 * Electron session explicitly: `setProxy` with the proxy host, plus a
 * session `login` handler that answers proxy auth challenges.
 *
 * On a normal user machine neither variable is set and this module is
 * a no-op. Proxy credentials are never logged.
 */

export interface ProxyConfig {
  /** Proxy rules string for Electron `setProxy`, e.g. `http://host:3128`. */
  server: string;
  host: string;
  port: string;
  username?: string;
  password?: string;
  /** Semicolon-separated bypass list from `no_proxy`, if present. */
  bypassRules?: string;
}

import type { App, Session } from 'electron';

/** Electron session; tests pass a structural fake cast to this type. */
export type ProxySession = Session;

/**
 * Parse `https_proxy`/`HTTPS_PROXY` (falling back to the http variants)
 * from an environment map. Returns undefined when no usable proxy is
 * configured, so callers can leave the session untouched.
 */
export function parseProxyEnv(
  env: Record<string, string | undefined>,
): ProxyConfig | undefined {
  const raw =
    env.https_proxy ?? env.HTTPS_PROXY ?? env.http_proxy ?? env.HTTP_PROXY;
  if (!raw || !raw.trim()) return undefined;

  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (!url.hostname) return undefined;

  const scheme = url.protocol.replace(/:$/, '') || 'http';
  const port = url.port || (scheme === 'https' ? '443' : '80');
  const config: ProxyConfig = {
    server: `${scheme}://${url.hostname}:${port}`,
    host: url.hostname,
    port,
  };
  if (url.username) config.username = decodeURIComponent(url.username);
  if (url.password) config.password = decodeURIComponent(url.password);

  const noProxy = env.no_proxy ?? env.NO_PROXY;
  if (noProxy && noProxy.trim()) {
    config.bypassRules = noProxy
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .join(';');
  }
  return config;
}

// Targets that already have our login handler, so configuring twice
// never stacks duplicate handlers.
const configuredTargets = new WeakSet<object>();

/**
 * Apply a parsed proxy config to an Electron session. Safe to call
 * more than once on the same session.
 */
export async function applyProxyToSession(
  session: ProxySession,
  config: ProxyConfig,
): Promise<void> {
  await session.setProxy({
    proxyRules: config.server,
    ...(config.bypassRules ? { proxyBypassRules: config.bypassRules } : {}),
  });
}

/**
 * Answer proxy authentication challenges. Electron emits `login` on
 * the app object (not the session) for both the main window and the
 * capture WebContentsView. Website auth challenges never receive the
 * proxy credentials.
 */
export function installProxyLoginHandler(app: App, config: ProxyConfig): void {
  if (!config.username || configuredTargets.has(app)) return;
  configuredTargets.add(app);
  const { username, password } = config;
  app.on('login', (event, _webContents, _request, authInfo, callback) => {
    if (authInfo.isProxy) {
      event.preventDefault();
      callback(username, password ?? '');
    } else {
      callback();
    }
  });
}

/**
 * Configure proxying from the environment: setProxy on each session
 * plus the app-level login handler. Returns the applied config, or
 * undefined when no proxy env is set (normal user machines: nothing
 * is touched).
 */
export async function configureProxyFromEnv(
  app: App,
  sessions: ProxySession[],
  env: Record<string, string | undefined> = process.env,
): Promise<ProxyConfig | undefined> {
  const config = parseProxyEnv(env);
  if (!config) return undefined;
  for (const session of sessions) {
    await applyProxyToSession(session, config);
  }
  installProxyLoginHandler(app, config);
  // Host and port only — never credentials.
  console.log(`[orgsaathi] Using proxy ${config.host}:${config.port} from environment`);
  return config;
}
