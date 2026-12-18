import { readFile, writeFile } from 'node:fs/promises';
import { validateTestCase, type TestCase } from '@orgsaathi/core';

export interface ProjectDialogs {
  /** Resolves to the chosen file path, or null when the user cancels. */
  showOpen(): Promise<string | null>;
  showSave(defaultFileName: string): Promise<string | null>;
}

export interface ProjectFileIo {
  read(path: string): Promise<string>;
  write(path: string, contents: string): Promise<void>;
}

export interface OpenedProject {
  path: string;
  testCase: TestCase;
}

export interface SavedProject {
  path: string;
}

const defaultIo: ProjectFileIo = {
  read: (path) => readFile(path, 'utf8'),
  write: (path, contents) => writeFile(path, contents, 'utf8'),
};

/**
 * Opens and saves test case JSON files. Every file is checked with the
 * core validator on the way in and on the way out, so Studio never
 * loads or writes a test file the Runner would reject.
 */
export class ProjectService {
  readonly #dialogs: ProjectDialogs;
  readonly #io: ProjectFileIo;

  constructor(dialogs: ProjectDialogs, io: ProjectFileIo = defaultIo) {
    this.#dialogs = dialogs;
    this.#io = io;
  }

  /** Returns null when the user cancels the open dialog. */
  async open(): Promise<OpenedProject | null> {
    const path = await this.#dialogs.showOpen();
    if (!path) return null;
    const raw = await this.#io.read(path);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`${path} is not valid JSON.`);
    }
    const validation = validateTestCase(parsed);
    if (!validation.valid || !validation.value) {
      throw new Error(
        `This test file has problems:\n${validation.errors.map((e) => `- ${e}`).join('\n')}`,
      );
    }
    return { path, testCase: validation.value };
  }

  /** Saves to `path` when given, otherwise asks with a save dialog. Null means cancelled. */
  async save(testCase: TestCase, path?: string): Promise<SavedProject | null> {
    const validation = validateTestCase(testCase);
    if (!validation.valid || !validation.value) {
      throw new Error(
        `Fix these problems before saving:\n${validation.errors.map((e) => `- ${e}`).join('\n')}`,
      );
    }
    const target = path ?? (await this.#dialogs.showSave(defaultFileName(validation.value)));
    if (!target) return null;
    await this.#io.write(target, `${JSON.stringify(validation.value, null, 2)}\n`);
    return { path: target };
  }
}

function defaultFileName(testCase: TestCase): string {
  const slug = testCase.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'test-case'}.testcase.json`;
}
