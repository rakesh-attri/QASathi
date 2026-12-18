import {
  DEFAULT_SALESFORCE_API_VERSION,
  MetadataCache,
  type GlobalDescribe,
  type GlobalObjectSummary,
  type ObjectDescribe,
} from '@orgsaathi/salesforce';

/** What MetadataService needs from the Salesforce session. */
export interface MetadataProvider {
  instanceUrl(): string | undefined;
  describeGlobal(): Promise<GlobalDescribe>;
  describeObject(objectApiName: string): Promise<ObjectDescribe>;
}

/** JSON persistence for the metadata cache, keyed per org + API version. */
export interface MetadataStorage {
  load(key: string): string | null;
  save(key: string, data: string): void;
}

export type MetadataPhase = 'idle' | 'fetching' | 'ready' | 'error';

export interface MetadataStatus {
  phase: MetadataPhase;
  instanceUrl?: string | undefined;
  apiVersion: string;
  /** Objects described so far in the current/last fetch. */
  fetched: number;
  /** Objects queued for describe in the current/last fetch. */
  total: number;
  objectCount: number;
  fieldCount: number;
  /** ISO timestamp of the last completed fetch, when known. */
  fetchedAt?: string | undefined;
  stale: boolean;
  /** Objects whose describe failed in the last fetch. */
  failures: string[];
  error?: string | undefined;
}

export interface MetadataFieldPayload {
  apiName: string;
  label: string;
  type: string;
  picklistValues: string[];
  required: boolean;
  updateable: boolean;
  createable: boolean;
  referenceTo: string[];
}

export interface MetadataObjectPayload {
  apiName: string;
  label: string;
  custom: boolean;
  fields: MetadataFieldPayload[];
}

export interface MetadataPayload {
  status: MetadataStatus;
  objects: MetadataObjectPayload[];
}

export interface MetadataServiceDeps {
  provider: MetadataProvider;
  storage: MetadataStorage;
  apiVersion?: string;
  /** Objects described in parallel per batch. */
  batchSize?: number;
  /** Cache older than this is stale and re-fetched on connect. */
  staleAfterMs?: number;
  now?: () => number;
  onProgress?: (status: MetadataStatus) => void;
}

export const DEFAULT_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export function isStale(
  fetchedAt: string | undefined,
  nowMs: number,
  staleAfterMs: number = DEFAULT_STALE_AFTER_MS,
): boolean {
  if (!fetchedAt) return true;
  const fetchedMs = Date.parse(fetchedAt);
  if (Number.isNaN(fetchedMs)) return true;
  return nowMs - fetchedMs > staleAfterMs;
}

/** History/share/feed/change-event shadows and non-queryable system objects are noise for test authoring. */
export function isDescribableObject(summary: GlobalObjectSummary): boolean {
  const name = summary.name;
  if (/(History|Share|Feed)$/.test(name) || /__ChangeEvent$/.test(name)) return false;
  if (summary.queryable === false && summary.createable !== true) return false;
  return true;
}

const PRIORITY_OBJECTS = [
  'Lead', 'Account', 'Contact', 'Opportunity', 'Case', 'Task', 'Campaign', 'User',
];

export function orderObjects(summaries: GlobalObjectSummary[]): GlobalObjectSummary[] {
  const rank = (name: string) => {
    const index = PRIORITY_OBJECTS.indexOf(name);
    return index === -1 ? PRIORITY_OBJECTS.length : index;
  };
  return [...summaries].sort(
    (a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name),
  );
}

interface PersistedMetadata {
  instanceUrl: string;
  apiVersion: string;
  fetchedAt: string;
  cache: string;
}

/**
 * Owns org metadata in the main process.
 *
 * On connect it auto-fetches: describe global first, then object
 * describes in background batches, reporting progress as it goes. The
 * result is cached in memory (MetadataCache from @orgsaathi/salesforce)
 * and persisted as JSON keyed by instance URL + API version, so a
 * restart shows the Org Explorer instantly and only re-fetches when the
 * cache is stale or the user refreshes.
 */
export class MetadataService {
  readonly #deps: MetadataServiceDeps;
  readonly #apiVersion: string;
  readonly #batchSize: number;
  readonly #staleAfterMs: number;
  #cache = new MetadataCache();
  #status: MetadataStatus;
  #inFlight: Promise<MetadataStatus> | null = null;

  constructor(deps: MetadataServiceDeps) {
    this.#deps = deps;
    this.#apiVersion = deps.apiVersion ?? DEFAULT_SALESFORCE_API_VERSION;
    this.#batchSize = Math.max(1, deps.batchSize ?? 20);
    this.#staleAfterMs = deps.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
    this.#status = {
      phase: 'idle',
      apiVersion: this.#apiVersion,
      fetched: 0,
      total: 0,
      objectCount: 0,
      fieldCount: 0,
      stale: true,
      failures: [],
    };
  }

  status(): MetadataStatus {
    return {
      ...this.#status,
      stale: isStale(this.#status.fetchedAt, this.#now(), this.#staleAfterMs),
    };
  }

  /** Full metadata for the renderer: Org Explorer tree + capture resolution. */
  payload(): MetadataPayload {
    const objects = this.#cache
      .listObjects()
      .map((summary) => this.#cache.getObject(summary.name))
      .filter((object): object is ObjectDescribe => object !== undefined)
      .map(toObjectPayload);
    return { status: this.status(), objects: orderPayload(objects) };
  }

  /**
   * Called after a successful connect (and at startup when a stored
   * connection exists). Loads the persisted cache immediately, then
   * fetches in the background when the cache is missing or stale.
   * Never blocks the caller on the network.
   */
  autoFetch(): void {
    const instanceUrl = this.#deps.provider.instanceUrl();
    if (!instanceUrl) return;
    const loaded = this.#loadPersisted(instanceUrl);
    if (loaded && !this.status().stale) return;
    void this.refresh().catch(() => undefined);
  }

  /** Force a full re-fetch. Concurrent calls share one fetch. */
  refresh(): Promise<MetadataStatus> {
    if (this.#inFlight) return this.#inFlight;
    this.#inFlight = this.#fetchAll().finally(() => {
      this.#inFlight = null;
    });
    return this.#inFlight;
  }

  /** Drop in-memory metadata on disconnect; the disk cache stays for next time. */
  clear(): void {
    this.#cache = new MetadataCache();
    this.#setStatus({
      phase: 'idle',
      fetched: 0,
      total: 0,
      objectCount: 0,
      fieldCount: 0,
      fetchedAt: undefined,
      failures: [],
      error: undefined,
      instanceUrl: undefined,
    });
  }

  /** Seed demo metadata (screenshot/demo mode only, no org needed). */
  seedDemo(objects: ObjectDescribe[], instanceUrl = 'https://demo.my.salesforce.com'): void {
    this.#cache = new MetadataCache();
    this.#cache.setGlobalDescribe({
      sobjects: objects.map((object) => ({
        name: object.name,
        label: object.label,
        ...(object.custom !== undefined ? { custom: object.custom } : {}),
        ...(object.createable !== undefined ? { createable: object.createable } : {}),
        ...(object.updateable !== undefined ? { updateable: object.updateable } : {}),
        ...(object.queryable !== undefined ? { queryable: object.queryable } : {}),
      })),
    });
    this.#cache.setObjects(objects);
    const fetchedAt = new Date(this.#now()).toISOString();
    this.#setStatus({
      phase: 'ready',
      instanceUrl,
      fetched: objects.length,
      total: objects.length,
      objectCount: objects.length,
      fieldCount: objects.reduce((n, object) => n + object.fields.length, 0),
      fetchedAt,
      failures: [],
      error: undefined,
    });
  }

  async #fetchAll(): Promise<MetadataStatus> {
    const instanceUrl = this.#deps.provider.instanceUrl();
    if (!instanceUrl) {
      throw new Error('No Salesforce org is connected yet. Connect an org first.');
    }
    this.#setStatus({
      phase: 'fetching',
      instanceUrl,
      fetched: 0,
      total: 0,
      failures: [],
      error: undefined,
    });
    try {
      const global = await this.#deps.provider.describeGlobal();
      const queue = orderObjects(global.sobjects.filter(isDescribableObject));
      const cache = new MetadataCache();
      cache.setGlobalDescribe(global);
      const failures: string[] = [];
      let fetched = 0;
      this.#setStatus({ total: queue.length });

      for (let start = 0; start < queue.length; start += this.#batchSize) {
        const batch = queue.slice(start, start + this.#batchSize);
        const results = await Promise.allSettled(
          batch.map((summary) => this.#deps.provider.describeObject(summary.name)),
        );
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            cache.setObject(result.value);
          } else {
            failures.push(batch[index]!.name);
          }
        });
        fetched += batch.length;
        // Publish partial results so capture and the Explorer improve
        // while the rest of the org is still downloading.
        this.#cache = cache;
        this.#setStatus({
          fetched,
          objectCount: countObjects(cache),
          fieldCount: countFields(cache),
          failures: [...failures],
        });
      }

      const fetchedAt = new Date(this.#now()).toISOString();
      this.#cache = cache;
      this.#persist(instanceUrl, fetchedAt);
      this.#setStatus({
        phase: 'ready',
        fetched,
        total: queue.length,
        objectCount: countObjects(cache),
        fieldCount: countFields(cache),
        fetchedAt,
        failures,
      });
      return this.status();
    } catch (error) {
      this.#setStatus({
        phase: 'error',
        error: error instanceof Error ? error.message : 'Metadata fetch failed.',
      });
      throw error;
    }
  }

  #loadPersisted(instanceUrl: string): boolean {
    try {
      const raw = this.#deps.storage.load(this.#storageKey(instanceUrl));
      if (!raw) return false;
      const persisted = JSON.parse(raw) as PersistedMetadata;
      if (persisted.instanceUrl !== instanceUrl || persisted.apiVersion !== this.#apiVersion) {
        return false;
      }
      this.#cache = MetadataCache.deserialize(persisted.cache);
      this.#setStatus({
        phase: 'ready',
        instanceUrl,
        fetched: countObjects(this.#cache),
        total: countObjects(this.#cache),
        objectCount: countObjects(this.#cache),
        fieldCount: countFields(this.#cache),
        fetchedAt: persisted.fetchedAt,
        failures: [],
        error: undefined,
      });
      return true;
    } catch {
      return false;
    }
  }

  #persist(instanceUrl: string, fetchedAt: string): void {
    const persisted: PersistedMetadata = {
      instanceUrl,
      apiVersion: this.#apiVersion,
      fetchedAt,
      cache: this.#cache.serialize(),
    };
    try {
      this.#deps.storage.save(this.#storageKey(instanceUrl), JSON.stringify(persisted));
    } catch {
      // A cache write failure must not fail the fetch itself.
    }
  }

  #storageKey(instanceUrl: string): string {
    return `${instanceUrl}|${this.#apiVersion}`;
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  #setStatus(patch: Partial<MetadataStatus>): void {
    this.#status = { ...this.#status, ...patch };
    this.#deps.onProgress?.(this.status());
  }
}

function countObjects(cache: MetadataCache): number {
  return cache
    .listObjects()
    .filter((summary) => cache.hasObject(summary.name)).length;
}

function countFields(cache: MetadataCache): number {
  return cache
    .listObjects()
    .reduce((n, summary) => n + (cache.getObject(summary.name)?.fields.length ?? 0), 0);
}

function toObjectPayload(object: ObjectDescribe): MetadataObjectPayload {
  return {
    apiName: object.name,
    label: object.label,
    custom: object.custom === true,
    fields: object.fields.map((field) => ({
      apiName: field.name,
      label: field.label,
      type: field.type,
      picklistValues: (field.picklistValues ?? [])
        .filter((value) => value.active !== false)
        .map((value) => value.value),
      required: field.nillable === false && field.createable === true,
      updateable: field.updateable === true,
      createable: field.createable === true,
      referenceTo: field.referenceTo ?? [],
    })),
  };
}

function orderPayload(objects: MetadataObjectPayload[]): MetadataObjectPayload[] {
  const rank = (name: string) => {
    const index = PRIORITY_OBJECTS.indexOf(name);
    return index === -1 ? PRIORITY_OBJECTS.length : index;
  };
  return [...objects].sort(
    (a, b) => rank(a.apiName) - rank(b.apiName) || a.apiName.localeCompare(b.apiName),
  );
}
