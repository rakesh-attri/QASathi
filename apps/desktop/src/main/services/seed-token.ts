import * as fs from 'node:fs';
import type { StoredConnection } from './salesforce-service';

/**
 * Headless/CI seeding writes the refresh token to a seed file (see
 * studio-ipc). Salesforce may rotate the refresh token on any refresh
 * — the active-connection path and the per-persona Runner path alike
 * — and the replacement must be persisted back to that seed file, or
 * the next reader presents a dead token. Only the seeded connection
 * (matching instance URL and, when set, client ID) may write to the
 * seed file, so a different org's rotation never overwrites it.
 * The token is never logged.
 */
export function persistSeedRefreshToken(
  connection: StoredConnection,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const seedFile = env.ORGSAATHI_SEED_REFRESH_TOKEN_FILE;
  if (!seedFile || !connection.refreshToken) return false;
  const seedInstance = env.ORGSAATHI_SEED_INSTANCE_URL?.trim().replace(/\/+$/, '');
  if (seedInstance && connection.instanceUrl.replace(/\/+$/, '') !== seedInstance) {
    return false;
  }
  const seedClientId = env.ORGSAATHI_SEED_CLIENT_ID?.trim();
  if (seedClientId && connection.clientId !== seedClientId) return false;
  try {
    fs.writeFileSync(seedFile, connection.refreshToken, { mode: 0o600 });
    // writeFileSync's mode only applies on creation; tighten an
    // existing file too.
    fs.chmodSync(seedFile, 0o600);
    return true;
  } catch {
    return false; // best effort; persona storage remains authoritative
  }
}
