export interface PicklistValue {
  label: string;
  value: string;
  active?: boolean;
  defaultValue?: boolean;
}

export interface FieldDescribe {
  name: string;
  label: string;
  type: string;
  custom?: boolean;
  nillable?: boolean;
  createable?: boolean;
  updateable?: boolean;
  referenceTo?: string[];
  relationshipName?: string | null;
  picklistValues?: PicklistValue[];
  [key: string]: unknown;
}

export interface ObjectDescribe {
  name: string;
  label: string;
  labelPlural?: string;
  custom?: boolean;
  createable?: boolean;
  updateable?: boolean;
  deletable?: boolean;
  queryable?: boolean;
  fields: FieldDescribe[];
  [key: string]: unknown;
}

export interface GlobalObjectSummary {
  name: string;
  label: string;
  labelPlural?: string;
  custom?: boolean;
  createable?: boolean;
  updateable?: boolean;
  deletable?: boolean;
  queryable?: boolean;
  [key: string]: unknown;
}

export interface GlobalDescribe {
  encoding?: string;
  maxBatchSize?: number;
  sobjects: GlobalObjectSummary[];
  [key: string]: unknown;
}

export interface MetadataCacheSnapshot {
  version: 1;
  globalDescribe?: GlobalDescribe;
  objects: ObjectDescribe[];
}

/**
 * In-memory Salesforce metadata cache with JSON serialization.
 *
 * The desktop app can persist {@link MetadataCache.serialize} output in
 * SQLite or a project cache file and restore it with
 * {@link MetadataCache.deserialize}.
 */
export class MetadataCache {
  #globalDescribe: GlobalDescribe | undefined;
  #objects = new Map<string, ObjectDescribe>();

  setGlobalDescribe(globalDescribe: GlobalDescribe): void {
    this.#globalDescribe = structuredClone(globalDescribe);
  }

  getGlobalDescribe(): GlobalDescribe | undefined {
    return this.#globalDescribe
      ? structuredClone(this.#globalDescribe)
      : undefined;
  }

  setObject(objectDescribe: ObjectDescribe): void {
    this.#objects.set(
      normalizeApiName(objectDescribe.name),
      structuredClone(objectDescribe),
    );
  }

  setObjects(objects: Iterable<ObjectDescribe>): void {
    for (const objectDescribe of objects) {
      this.setObject(objectDescribe);
    }
  }

  getObject(objectApiName: string): ObjectDescribe | undefined {
    const objectDescribe = this.#objects.get(normalizeApiName(objectApiName));
    return objectDescribe ? structuredClone(objectDescribe) : undefined;
  }

  hasObject(objectApiName: string): boolean {
    return this.#objects.has(normalizeApiName(objectApiName));
  }

  listObjects(): GlobalObjectSummary[] {
    if (this.#globalDescribe) {
      return structuredClone(this.#globalDescribe.sobjects);
    }

    return [...this.#objects.values()].map((objectDescribe) => ({
      name: objectDescribe.name,
      label: objectDescribe.label,
      labelPlural: objectDescribe.labelPlural,
      custom: objectDescribe.custom,
      createable: objectDescribe.createable,
      updateable: objectDescribe.updateable,
      deletable: objectDescribe.deletable,
      queryable: objectDescribe.queryable,
    }));
  }

  findFieldByApiName(
    objectApiName: string,
    fieldApiName: string,
  ): FieldDescribe | undefined {
    const objectDescribe = this.#objects.get(normalizeApiName(objectApiName));
    const field = objectDescribe?.fields.find(
      (candidate) =>
        normalizeApiName(candidate.name) === normalizeApiName(fieldApiName),
    );
    return field ? structuredClone(field) : undefined;
  }

  /**
   * Find every field whose label matches, ignoring case, extra spaces,
   * and a trailing required marker. Multiple matches are returned so the
   * caller can ask the user instead of guessing.
   */
  findFieldsByLabel(
    objectApiName: string,
    label: string,
  ): FieldDescribe[] {
    const objectDescribe = this.#objects.get(normalizeApiName(objectApiName));
    if (!objectDescribe) {
      return [];
    }

    const wanted = normalizeLabel(label);
    return objectDescribe.fields
      .filter((field) => normalizeLabel(field.label) === wanted)
      .map((field) => structuredClone(field));
  }

  findFieldByLabel(
    objectApiName: string,
    label: string,
  ): FieldDescribe | undefined {
    const matches = this.findFieldsByLabel(objectApiName, label);
    return matches.length === 1 ? matches[0] : undefined;
  }

  clear(): void {
    this.#globalDescribe = undefined;
    this.#objects.clear();
  }

  snapshot(): MetadataCacheSnapshot {
    return {
      version: 1,
      globalDescribe: this.getGlobalDescribe(),
      objects: [...this.#objects.values()].map((objectDescribe) =>
        structuredClone(objectDescribe),
      ),
    };
  }

  serialize(): string {
    return JSON.stringify(this.snapshot());
  }

  static fromSnapshot(snapshot: MetadataCacheSnapshot): MetadataCache {
    if (snapshot.version !== 1 || !Array.isArray(snapshot.objects)) {
      throw new RangeError("Unsupported metadata cache snapshot.");
    }

    const cache = new MetadataCache();
    if (snapshot.globalDescribe) {
      cache.setGlobalDescribe(snapshot.globalDescribe);
    }
    cache.setObjects(snapshot.objects);
    return cache;
  }

  static deserialize(serialized: string): MetadataCache {
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized) as unknown;
    } catch (cause) {
      throw new RangeError("Metadata cache data is not valid JSON.", {
        cause,
      });
    }

    if (!isRecord(parsed)) {
      throw new RangeError("Unsupported metadata cache snapshot.");
    }

    return MetadataCache.fromSnapshot(parsed as unknown as MetadataCacheSnapshot);
  }
}

export function normalizeLabel(label: string): string {
  return label
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[:*]+$/g, "")
    .trim()
    .toLocaleLowerCase("en-US");
}

function normalizeApiName(apiName: string): string {
  return apiName.trim().toLocaleLowerCase("en-US");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
