import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The workspace packages (@orgsaathi/runner, @orgsaathi/test-management,
 * @orgsaathi/integrations, ...) are ESM-only while the desktop main
 * process compiles to CommonJS, so they are loaded with a native
 * dynamic import. Resolution tries the package name first (installed
 * layout) and falls back to the monorepo layout next to the app
 * (packages/<name>/dist/...), the same pattern the Runner service
 * uses. Subpaths such as "@orgsaathi/test-management/node" map to
 * packages/test-management/dist/node.js in the fallback.
 */

const nativeImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

export async function importEsmPackage(
  packageName: string,
): Promise<Record<string, unknown>> {
  try {
    return await nativeImport(packageName);
  } catch {
    const withoutScope = packageName.replace(/^@orgsaathi\//, '');
    const [name, ...subpath] = withoutScope.split('/');
    const entry = subpath.length > 0 ? `${subpath.join('/')}.js` : 'index.js';
    // dist-electron/services -> repo root is four levels up.
    const candidate = path.join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'packages',
      name,
      'dist',
      entry,
    );
    return nativeImport(pathToFileURL(candidate).toString());
  }
}
