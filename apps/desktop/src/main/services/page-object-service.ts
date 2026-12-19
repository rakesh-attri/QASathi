import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Page object file (page-objects.json in the project root) IO for the
 * desktop app. The merge/validation logic lives in @orgsaathi/capture
 * (saveFieldToPageObject / parsePageObjectFileText, pure functions
 * over JSON text); this module owns reading and writing the file.
 * Capture is ESM-only while main compiles to CommonJS, so it is
 * loaded with a native dynamic import, same as the Runner packages.
 */

export const PAGE_OBJECTS_FILE = 'page-objects.json';

export interface PageObjectField {
  name: string;
  label: string;
  object?: string;
  field?: string;
  selector?: string;
  frame?: string;
  kind?: string;
}

export interface PageObjectFile {
  formatVersion: 1;
  pageObjects: Array<{ name: string; object?: string; fields: PageObjectField[] }>;
}

export interface SaveFieldOutcome {
  /** Absolute path of page-objects.json that was written. */
  path: string;
  screenName: string;
  field: PageObjectField;
}

const nativeImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

async function importCapture(): Promise<Record<string, unknown>> {
  try {
    return await nativeImport('@orgsaathi/capture');
  } catch {
    const candidate = path.join(
      __dirname, '..', '..', '..', '..', 'packages', 'capture', 'dist', 'index.js',
    );
    return nativeImport(pathToFileURL(candidate).toString());
  }
}

export function pageObjectsPath(projectRoot: string): string {
  return path.join(projectRoot, PAGE_OBJECTS_FILE);
}

/**
 * Load page-objects.json from the project root for RunOptions.
 * Returns undefined when the project has no such file (the Runner
 * then reports steps that reference a page object clearly); a file
 * that exists but is invalid fails the run with the file named,
 * rather than silently running without the locators.
 */
export async function loadPageObjects(
  projectRoot: string | null | undefined,
): Promise<PageObjectFile | undefined> {
  if (!projectRoot) return undefined;
  const file = pageObjectsPath(projectRoot);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(
      `Could not read ${PAGE_OBJECTS_FILE} in the project folder: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const capture = await importCapture();
  const parse = capture.parsePageObjectFileText as (json: string) => PageObjectFile;
  try {
    return parse(text);
  } catch (error) {
    throw new Error(
      `${PAGE_OBJECTS_FILE} in the project folder is invalid: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Save one captured field into the project's page-objects.json,
 * creating the file/screen entry when needed and replacing a field
 * with the same name. Writes atomically (temp file + rename) so a
 * crash cannot leave a half-written page object file.
 */
export async function saveFieldToPageObjectFile(
  projectRoot: string | null | undefined,
  snapshot: unknown,
  resolution: unknown,
): Promise<SaveFieldOutcome> {
  if (!projectRoot) {
    throw new Error(
      'Open or create a project first. Page objects are saved in the project folder.',
    );
  }
  if (!snapshot || typeof snapshot !== 'object') {
    throw new Error('Capture a field first, then save it to a page object.');
  }
  if (!resolution || typeof resolution !== 'object') {
    throw new Error(
      'This capture has no field identification yet. Capture the field again so it can be identified.',
    );
  }
  const file = pageObjectsPath(projectRoot);
  let existing: string | undefined;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(
        `Could not read ${PAGE_OBJECTS_FILE} in the project folder: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const capture = await importCapture();
  const save = capture.saveFieldToPageObject as (
    existingJson: string | undefined,
    snapshot: unknown,
    resolution: unknown,
  ) => { json: string; screenName: string; field: PageObjectField };
  let result: { json: string; screenName: string; field: PageObjectField };
  try {
    result = save(existing, snapshot, resolution);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      existing !== undefined && /page object file/i.test(message)
        ? `${PAGE_OBJECTS_FILE} in the project folder is invalid: ${message}`
        : message,
    );
  }
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, result.json, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return { path: file, screenName: result.screenName, field: result.field };
}
