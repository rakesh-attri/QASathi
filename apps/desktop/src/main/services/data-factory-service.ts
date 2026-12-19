import * as fs from 'node:fs';
import * as path from 'node:path';
import { importEsmPackage } from './dynamic-import';

/**
 * Data Factory desktop service: generate tagged test records in the
 * connected org, list them, and clean them up by tag.
 *
 * Generation builds on @orgsaathi/runner's data factory: for the
 * supported objects (Lead, Account, Contact, Case) realistic seeded
 * records are generated and the panel's field values are overlaid,
 * with "{n}" replaced by the 1-based row number. Other objects use
 * exactly the panel's field values. Every record carries the tag
 * marker "[orgsaathi:<tag>]" in its Description (when the object has
 * one in the generated/field values), and every created record is
 * also written to a project registry
 * (.orgsaathi/data-factory-records.json) so list/cleanup work for any
 * object and survive app restarts. Cleanup deletes registry records
 * for the tag plus, for supported objects, anything else in the org
 * carrying the tag marker (runner cleanupTestData).
 *
 * No connection means a plain-language error, never fake records.
 */

export interface DataFactoryRecordView {
  id: string;
  object: string;
  name?: string;
  tag: string;
  createdAt: string;
}

export interface DataFactoryGenerateRequest {
  object: string;
  count: number;
  tag: string;
  fields: Record<string, string>;
}

export interface DataFactoryApi {
  createRecords(
    object: string,
    records: Array<Record<string, unknown>>,
  ): Promise<Array<{ id?: string; success: boolean; errors: Array<{ message: string }> }>>;
  deleteRecords(
    ids: string[],
  ): Promise<Array<{ id?: string; success: boolean; errors: Array<{ message: string }> }>>;
  query(soql: string): Promise<{ records: Array<Record<string, unknown>>; nextRecordsUrl?: string }>;
  queryAll?(soql: string): Promise<Array<Record<string, unknown>>>;
}

export interface DataFactoryConnection {
  instanceUrl: string;
  environment: 'production' | 'sandbox';
  api: DataFactoryApi;
}

interface RegistryRecord extends DataFactoryRecordView {
  instanceUrl: string;
}

interface RunnerDataFactory {
  generateRecords(
    object: string,
    count: number,
    options: { tag: string; seed?: string | number },
  ): Array<Record<string, string>>;
  isDataFactoryObject(value: string): boolean;
  tagMarker(tag: string): string;
  tagMarkerField(object: string): string;
  cleanupTestData(
    api: DataFactoryApi,
    spec: { tag: string; objects?: string[] },
  ): Promise<{
    deletedIds: string[];
    failures: Array<{ id: string; message: string }>;
  }>;
}

export interface DataFactoryServiceDeps {
  /** Active connection API, or null when no org is connected. */
  connection: () => Promise<DataFactoryConnection | null>;
  /** Open project root (registry lives under .orgsaathi), or null. */
  projectRoot: () => string | null;
  now?: () => Date;
  /** Injectable runner data factory for tests. */
  loadRunner?: () => Promise<RunnerDataFactory>;
}

const NO_PROJECT =
  'Open or create a project first. Generated records are tracked inside the project folder.';
const NO_CONNECTION =
  'No Salesforce org is connected, so test records cannot be created or deleted. ' +
  'Open Connections, sign in to an org, then try again.';

export function validateGenerateRequest(
  request: DataFactoryGenerateRequest,
): DataFactoryGenerateRequest {
  if (!request || typeof request !== 'object') {
    throw new Error('Data factory request is missing. Fill in the panel and generate again.');
  }
  const object = String(request.object ?? '').trim();
  if (!/^[A-Za-z][A-Za-z0-9_]*(__c)?$/.test(object)) {
    throw new Error('Object is required: give a Salesforce object API name, for example Lead.');
  }
  if (!Number.isInteger(request.count) || request.count < 1 || request.count > 200) {
    throw new Error(
      `Count must be a whole number between 1 and 200 (got ${request.count}). ` +
        'Generate in several tagged batches for larger volumes.',
    );
  }
  const tag = String(request.tag ?? '').trim();
  if (!tag) {
    throw new Error('Tag is required: generated records carry it so cleanup can find them.');
  }
  if (tag.length > 60 || /[\[\]\n\r]/.test(tag)) {
    throw new Error(
      'The tag must be at most 60 characters and contain no brackets or line breaks, ' +
        'because it is stored inside each record\'s Description.',
    );
  }
  const fields: Record<string, string> = {};
  for (const [rawField, rawValue] of Object.entries(request.fields ?? {})) {
    const field = rawField.trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*(__c)?$/.test(field)) {
      throw new Error(
        `"${rawField}" is not a valid field API name. Use the API name, for example LastName.`,
      );
    }
    if (field === 'Id' || field === 'attributes') {
      throw new Error(`Field "${field}" is set by Salesforce and cannot be generated.`);
    }
    fields[field] = String(rawValue ?? '');
  }
  if (Object.keys(fields).length === 0) {
    throw new Error('Add at least one field value, for example LastName = Test {n}.');
  }
  return { object, count: request.count, tag, fields };
}

export class DataFactoryService {
  readonly #deps: DataFactoryServiceDeps;
  #runner: Promise<RunnerDataFactory> | undefined;

  constructor(deps: DataFactoryServiceDeps) {
    this.#deps = deps;
  }

  async #runnerModule(): Promise<RunnerDataFactory> {
    this.#runner ??= this.#deps.loadRunner
      ? this.#deps.loadRunner()
      : (importEsmPackage('@orgsaathi/runner') as Promise<unknown> as Promise<RunnerDataFactory>);
    return this.#runner;
  }

  #registryFile(): string {
    const root = this.#deps.projectRoot();
    if (!root) throw new Error(NO_PROJECT);
    return path.join(root, '.orgsaathi', 'data-factory-records.json');
  }

  #readRegistry(): RegistryRecord[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.#registryFile(), 'utf8')) as unknown;
      return Array.isArray(parsed)
        ? (parsed.filter(
            (entry) =>
              entry && typeof entry === 'object' &&
              typeof (entry as RegistryRecord).id === 'string',
          ) as RegistryRecord[])
        : [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      if (error instanceof Error && error.message === NO_PROJECT) throw error;
      throw new Error(
        'The data factory registry (.orgsaathi/data-factory-records.json) could not be read; ' +
          'it may be corrupt. Fix or delete the file, then try again. ' +
          'Records already in the org can still be cleaned up by tag.',
      );
    }
  }

  #writeRegistry(records: RegistryRecord[]): void {
    const file = this.#registryFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  /** Generated records tracked in this project, newest first. */
  list(tag?: string): DataFactoryRecordView[] {
    const wanted = tag?.trim();
    return this.#readRegistry()
      .filter((record) => !wanted || record.tag === wanted)
      .slice()
      .reverse()
      .map(({ instanceUrl: _instanceUrl, ...view }) => view);
  }

  async generate(
    rawRequest: DataFactoryGenerateRequest,
  ): Promise<DataFactoryRecordView[]> {
    const request = validateGenerateRequest(rawRequest);
    // Fail before touching the org when there is nowhere to track
    // the records for cleanup.
    this.#registryFile();
    const connection = await this.#deps.connection();
    if (!connection) throw new Error(NO_CONNECTION);
    const runner = await this.#runnerModule();
    const marker = runner.tagMarker(request.tag);

    const baseRecords = runner.isDataFactoryObject(request.object)
      ? runner.generateRecords(request.object, request.count, { tag: request.tag })
      : Array.from({ length: request.count }, () => ({}) as Record<string, string>);
    const records = baseRecords.map((base, index) => {
      const record: Record<string, unknown> = { ...base };
      for (const [field, value] of Object.entries(request.fields)) {
        record[field] = value.replace(/\{n\}/g, String(index + 1));
      }
      // The tag marker must survive a Description override, or
      // org-side cleanup by tag would miss the record.
      if (typeof record.Description === 'string' && !record.Description.includes(marker)) {
        record.Description = `${record.Description} ${marker}`.trim();
      }
      // Same for the filterable marker field cleanup actually queries
      // (Description cannot be filtered in SOQL). A long user value is
      // trimmed to keep the marker.
      if (runner.isDataFactoryObject(request.object)) {
        const markerField = runner.tagMarkerField(request.object);
        const current = record[markerField];
        if (typeof current !== 'string' || !current.includes(marker)) {
          const base = typeof current === 'string' ? current.trim() : '';
          const limit = markerField === 'Title' ? 128 : 255;
          const room = Math.max(0, limit - marker.length - 1);
          record[markerField] = base
            ? `${base.slice(0, room).trim()} ${marker}`.trim()
            : marker;
        }
      }
      return record;
    });

    const results = await connection.api.createRecords(request.object, records);
    const createdAt = (this.#deps.now ?? (() => new Date()))().toISOString();
    const created: RegistryRecord[] = [];
    const failures: string[] = [];
    results.forEach((result, index) => {
      if (result.success && result.id) {
        const record = records[index];
        const nameValue = record.Name ?? record.LastName ?? record.Subject;
        created.push({
          id: result.id,
          object: request.object,
          ...(typeof nameValue === 'string' && nameValue ? { name: nameValue } : {}),
          tag: request.tag,
          createdAt,
          instanceUrl: connection.instanceUrl,
        });
      } else {
        failures.push(
          `record ${index + 1}: ` +
            (result.errors.map((e) => e.message).join('; ') ||
              'Salesforce did not create it and gave no reason.'),
        );
      }
    });
    if (created.length > 0) {
      this.#writeRegistry([...this.#readRegistry(), ...created]);
    }
    if (failures.length > 0) {
      throw new Error(
        created.length > 0
          ? `Created ${created.length} of ${request.count} ${request.object} record(s) tagged ` +
            `"${request.tag}"; ${failures.length} failed (${failures.slice(0, 3).join(' | ')}` +
            `${failures.length > 3 ? ' | …' : ''}). The created records are listed in the ` +
            'Data Factory panel and can be removed with Clean up.'
          : `No ${request.object} records were created. Salesforce reported: ` +
            `${failures.slice(0, 3).join(' | ')}${failures.length > 3 ? ' | …' : ''}`,
      );
    }
    return created.map(({ instanceUrl: _instanceUrl, ...view }) => view);
  }

  /**
   * Delete every record carrying the tag: registry records for this
   * org, plus org-side tag-marker matches on supported objects.
   * Records created in a different org are reported, not deleted
   * from the wrong org, and stay in the registry.
   */
  async cleanup(tagInput: string): Promise<{ deleted: number; failed: string[] }> {
    const tag = String(tagInput ?? '').trim();
    if (!tag) {
      throw new Error('Tag is required: cleanup deletes the records carrying this tag.');
    }
    const registry = this.#readRegistry();
    const connection = await this.#deps.connection();
    if (!connection) throw new Error(NO_CONNECTION);
    const runner = await this.#runnerModule();
    // Validates the tag shape the same way generation does.
    runner.tagMarker(tag);

    const failed: string[] = [];
    const deletedIds = new Set<string>();
    const mine = registry.filter((record) => record.tag === tag);
    const inThisOrg = mine.filter(
      (record) => record.instanceUrl === connection.instanceUrl,
    );
    for (const record of mine) {
      if (record.instanceUrl !== connection.instanceUrl) {
        failed.push(
          `${record.object} ${record.id} was created in ${record.instanceUrl}; ` +
            'connect that org to clean it up.',
        );
      }
    }
    for (let i = 0; i < inThisOrg.length; i += 200) {
      const batch = inThisOrg.slice(i, i + 200);
      const results = await connection.api.deleteRecords(batch.map((r) => r.id));
      results.forEach((result, index) => {
        const record = batch[index];
        if (result.success) deletedIds.add(record.id);
        else {
          failed.push(
            `${record.object} ${record.id}: ` +
              (result.errors.map((e) => e.message).join('; ') ||
                'Salesforce did not delete it and gave no reason.'),
          );
        }
      });
    }

    // Org-side sweep for supported objects: catches records created
    // outside this project (CLI, another machine) with the same tag.
    try {
      const sweep = await runner.cleanupTestData(connection.api, { tag });
      for (const id of sweep.deletedIds) deletedIds.add(id);
      for (const failure of sweep.failures) {
        if (!deletedIds.has(failure.id)) failed.push(`${failure.id}: ${failure.message}`);
      }
    } catch (error) {
      // Registry records above are already deleted; a sweep failure
      // is reported, not fatal to the whole cleanup.
      failed.push(
        'Org-side tag sweep failed: ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    this.#writeRegistry(registry.filter((record) => !deletedIds.has(record.id)));
    return { deleted: deletedIds.size, failed };
  }
}
