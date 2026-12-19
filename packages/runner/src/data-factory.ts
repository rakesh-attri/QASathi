/**
 * Test data factory: generate realistic Salesforce records with a
 * seeded RNG (same seed, same data, on every machine), create them in
 * bulk batches, and clean them up again by tag.
 *
 * Every generated record carries the tag as `[orgsaathi:<tag>]` in its
 * Description and in a filterable text field (see TAG_MARKER_FIELDS),
 * so cleanup can find exactly the records a run created — never
 * anything else in the org. Description alone cannot be used for
 * cleanup: it is a long-text field on Case/Contact/Lead/Account and
 * SOQL refuses to filter on it (live proof 2026-12-19).
 *
 * Also home to the SQLite data source: read rows from a local .db /
 * .sqlite file (via node:sqlite where the runtime provides it) in the
 * same shape CSV/JSON data files produce.
 */

export const DATA_FACTORY_OBJECTS = ["Lead", "Account", "Contact", "Case"] as const;
export type DataFactoryObject = (typeof DATA_FACTORY_OBJECTS)[number];

export interface GenerateOptions {
  /** Seed for deterministic data. Same seed + tag + count = same records. */
  seed?: string | number;
  /** Tag written into every record for later cleanup. Required. */
  tag: string;
}

const FIRST_NAMES = [
  "Aarav", "Ananya", "Arjun", "Diya", "Kabir", "Meera", "Rohan", "Priya",
  "Vikram", "Sana", "Aditya", "Ishita", "Rahul", "Neha", "Karan", "Divya",
  "James", "Emily", "Michael", "Sarah", "David", "Laura", "Daniel", "Emma",
];
const LAST_NAMES = [
  "Sharma", "Patel", "Khan", "Reddy", "Iyer", "Singh", "Nair", "Gupta",
  "Mehta", "Rao", "Verma", "Das", "Smith", "Johnson", "Brown", "Taylor",
  "Wilson", "Davies", "Evans", "Thomas",
];
const COMPANY_WORDS = [
  "Acme", "Northwind", "Bluepeak", "Silverline", "Quantum", "Vertex",
  "Harbor", "Summit", "Cascade", "Meridian", "Atlas", "Nova", "Pinnacle",
  "Brightpath", "Ironwood", "Cloudhaven",
];
const COMPANY_SUFFIXES = ["Labs", "Systems", "Industries", "Solutions", "Group", "Technologies", "Partners", "Works"];
const CITIES: Array<[string, string, string]> = [
  ["Jaipur", "Rajasthan", "302001"],
  ["Hyderabad", "Telangana", "500001"],
  ["Pune", "Maharashtra", "411001"],
  ["Bengaluru", "Karnataka", "560001"],
  ["Austin", "TX", "73301"],
  ["Denver", "CO", "80201"],
  ["Chicago", "IL", "60601"],
  ["Seattle", "WA", "98101"],
];
const INDUSTRIES = ["Technology", "Healthcare", "Finance", "Manufacturing", "Retail", "Education", "Energy", "Logistics"];
const LEAD_SOURCES = ["Web", "Phone Inquiry", "Partner Referral", "Purchased List", "Trade Show"];
const CASE_SUBJECTS = [
  "Login page returns an error",
  "Invoice total does not match the quote",
  "Need to update the billing address",
  "Report export is missing recent records",
  "Password reset email never arrives",
  "Integration sync stopped overnight",
  "Mobile app crashes on the account screen",
  "Request to add a new team member",
];

/** Deterministic PRNG (mulberry32) seeded from a string or number. */
export function seededRng(seed: string | number): () => number {
  let h = 2166136261;
  const text = String(seed);
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function validateTag(tag: string): string {
  const trimmed = (tag ?? "").trim();
  if (!trimmed) {
    throw new Error(
      "A data tag is required so generated records can be cleaned up later. Pass a tag such as the CI run id or a date, for example --tag nightly-2026-12-19.",
    );
  }
  if (trimmed.length > 60 || /[\[\]\n\r]/.test(trimmed)) {
    throw new Error(
      "The data tag must be at most 60 characters and contain no brackets or line breaks, because it is stored inside each record's Description.",
    );
  }
  return trimmed;
}

export function tagMarker(tag: string): string {
  return `[orgsaathi:${validateTag(tag)}]`;
}

export function isDataFactoryObject(value: string): value is DataFactoryObject {
  return (DATA_FACTORY_OBJECTS as readonly string[]).includes(value);
}

/**
 * Filterable text field that also carries the tag marker, per object.
 * SOQL cannot filter on Description (long text), so cleanup queries
 * this field instead. Lengths: Title 128, Name 255, Subject 255; the
 * Account marker rides in Name because Account.Site does not exist
 * in every org (live proof 2026-12-19: "No such column 'Site'"); the
 * marker is at most 73 characters (tag capped at 60).
 */
export const TAG_MARKER_FIELDS: Record<DataFactoryObject, string> = {
  Lead: "Title",
  Account: "Name",
  Contact: "Title",
  Case: "Subject",
};

export function tagMarkerField(object: string): string {
  return TAG_MARKER_FIELDS[requireObject(object)];
}

function requireObject(object: string): DataFactoryObject {
  if (!isDataFactoryObject(object)) {
    throw new Error(
      `Unsupported object "${object}" for test data generation. Supported objects: ${DATA_FACTORY_OBJECTS.join(", ")}.`,
    );
  }
  return object;
}

/**
 * Generate `count` realistic records for an object. Pure and
 * deterministic for a given seed/tag/count; nothing is sent anywhere.
 */
export function generateRecords(
  object: string,
  count: number,
  options: GenerateOptions,
): Array<Record<string, string>> {
  const obj = requireObject(object);
  if (!Number.isInteger(count) || count < 1 || count > 10000) {
    throw new Error(
      `Count must be a whole number between 1 and 10000 (got ${count}). Generate in several tagged batches for larger volumes.`,
    );
  }
  const tag = validateTag(options.tag);
  const rng = seededRng(`${options.seed ?? "orgsaathi"}:${obj}:${tag}`);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rng() * items.length)];
  const marker = tagMarker(tag);
  const description = `OrgSaathi generated test data ${marker}`;
  const records: Array<Record<string, string>> = [];

  for (let i = 0; i < count; i++) {
    const first = pick(FIRST_NAMES);
    const last = pick(LAST_NAMES);
    const company = `${pick(COMPANY_WORDS)} ${pick(COMPANY_SUFFIXES)}`;
    const [city, state, postal] = pick(CITIES);
    const emailLocal = `${first}.${last}`.toLowerCase().replace(/[^a-z.]/g, "");
    const email = `${emailLocal}.${i + 1}@example.com`;
    const phone = `+1-555-${String(1000 + Math.floor(rng() * 9000))}`;
    switch (obj) {
      case "Lead":
        records.push({
          FirstName: first,
          LastName: last,
          Company: company,
          Email: email,
          Phone: phone,
          Title: `${pick(["Manager", "Director", "Analyst", "Engineer", "Consultant"])} ${marker}`,
          Industry: pick(INDUSTRIES),
          LeadSource: pick(LEAD_SOURCES),
          Status: "New",
          City: city,
          State: state,
          PostalCode: postal,
          Description: description,
        });
        break;
      case "Account":
        records.push({
          Name: `${company} ${i + 1} ${marker}`,
          Industry: pick(INDUSTRIES),
          Type: pick(["Customer", "Prospect", "Partner"]),
          Phone: phone,
          Website: `https://www.${company.toLowerCase().replace(/[^a-z]+/g, "")}.example.com`,
          BillingCity: city,
          BillingState: state,
          BillingPostalCode: postal,
          AnnualRevenue: String(100000 + Math.floor(rng() * 9900000)),
          NumberOfEmployees: String(10 + Math.floor(rng() * 4990)),
          Description: description,
        });
        break;
      case "Contact":
        records.push({
          FirstName: first,
          LastName: last,
          Email: email,
          Phone: phone,
          Title: `${pick(["Manager", "Director", "Analyst", "Engineer", "Consultant"])} ${marker}`,
          Department: pick(["Sales", "Support", "Finance", "Operations", "Engineering"]),
          MailingCity: city,
          MailingState: state,
          MailingPostalCode: postal,
          Description: description,
        });
        break;
      case "Case":
        records.push({
          Subject: `${pick(CASE_SUBJECTS)} (${i + 1}) ${marker}`,
          Status: "New",
          Origin: pick(["Web", "Phone", "Email"]),
          Priority: pick(["Low", "Medium", "High"]),
          Type: pick(["Problem", "Feature Request", "Question"]),
          Description: `${description}\nReported by ${first} ${last} (${email}).`,
        });
        break;
    }
  }
  return records;
}

/** Structural API the factory needs; SalesforceRestClient satisfies it. */
export interface DataFactoryApi {
  createRecords?(
    object: string,
    records: Array<Record<string, unknown>>,
  ): Promise<Array<{ id?: string; success: boolean; errors: Array<{ message: string }> }>>;
  deleteRecords?(
    ids: string[],
  ): Promise<Array<{ id?: string; success: boolean; errors: Array<{ message: string }> }>>;
  createRecord?(
    object: string,
    fields: Record<string, unknown>,
  ): Promise<{ id: string; success: boolean }>;
  deleteRecord?(object: string, id: string): Promise<void>;
  query(soql: string): Promise<{ records: Array<Record<string, unknown>>; nextRecordsUrl?: string }>;
  queryAll?(soql: string): Promise<Array<Record<string, unknown>>>;
}

export interface CreateTestDataResult {
  object: DataFactoryObject;
  tag: string;
  requested: number;
  createdIds: string[];
  failures: Array<{ index: number; message: string }>;
  dryRun: boolean;
  /** First generated record, so callers can show what would be created. */
  sample?: Record<string, string>;
}

function batches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function validateBatchSize(batchSize: number | undefined): number {
  const size = batchSize ?? 200;
  if (!Number.isInteger(size) || size < 1 || size > 200) {
    throw new Error(
      `Batch size must be a whole number between 1 and 200 (the Salesforce composite limit), got ${size}.`,
    );
  }
  return size;
}

/**
 * Generate and bulk-create records. With dryRun nothing is sent; the
 * result still reports the sample record and counts.
 */
export async function createTestData(
  api: DataFactoryApi | null,
  spec: { object: string; count: number } & GenerateOptions,
  options: { batchSize?: number; dryRun?: boolean } = {},
): Promise<CreateTestDataResult> {
  const object = requireObject(spec.object);
  const records = generateRecords(object, spec.count, spec);
  const base: CreateTestDataResult = {
    object,
    tag: validateTag(spec.tag),
    requested: spec.count,
    createdIds: [],
    failures: [],
    dryRun: Boolean(options.dryRun),
    sample: records[0],
  };
  if (options.dryRun) return base;
  if (!api) {
    throw new Error(
      "No Salesforce connection is configured, so test data cannot be created. Set the auth environment variables (see docs/ci) or use --dry-run to preview the records.",
    );
  }
  const batchSize = validateBatchSize(options.batchSize);
  let index = 0;
  for (const batch of batches(records, batchSize)) {
    if (api.createRecords) {
      const results = await api.createRecords(object, batch);
      results.forEach((result, i) => {
        if (result.success && result.id) base.createdIds.push(result.id);
        else {
          base.failures.push({
            index: index + i,
            message:
              result.errors.map((e) => e.message).join("; ") ||
              "Salesforce did not create this record and gave no reason.",
          });
        }
      });
    } else if (api.createRecord) {
      for (const [i, record] of batch.entries()) {
        try {
          const result = await api.createRecord(object, record);
          base.createdIds.push(result.id);
        } catch (error) {
          base.failures.push({
            index: index + i,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } else {
      throw new Error(
        "The Salesforce API client provided to the data factory cannot create records (no createRecords/createRecord).",
      );
    }
    index += batch.length;
  }
  return base;
}

/** SOQL that finds exactly the records a tag created. */
export function cleanupQuery(object: string, tag: string): string {
  const obj = requireObject(object);
  const marker = tagMarker(tag)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
  return `SELECT Id FROM ${obj} WHERE ${TAG_MARKER_FIELDS[obj]} LIKE '%${marker}%'`;
}

export interface CleanupTestDataResult {
  tag: string;
  dryRun: boolean;
  /** SOQL per object, so a dry run shows exactly what would be matched. */
  queries: Record<string, string>;
  found: Record<string, number>;
  deletedIds: string[];
  failures: Array<{ id: string; message: string }>;
}

/**
 * Delete every record carrying the tag. Objects are cleaned in
 * dependency-safe order (Case, Contact, Lead, Account) when several
 * are requested. With dryRun, records are counted but not deleted;
 * with no API client at all, only the queries are reported.
 */
export async function cleanupTestData(
  api: DataFactoryApi | null,
  spec: { tag: string; objects?: string[] },
  options: { batchSize?: number; dryRun?: boolean } = {},
): Promise<CleanupTestDataResult> {
  const tag = validateTag(spec.tag);
  const order: DataFactoryObject[] = ["Case", "Contact", "Lead", "Account"];
  const requested = spec.objects?.length
    ? order.filter((o) => spec.objects?.map(requireObject).includes(o))
    : order;
  const result: CleanupTestDataResult = {
    tag,
    dryRun: Boolean(options.dryRun),
    queries: {},
    found: {},
    deletedIds: [],
    failures: [],
  };
  for (const object of requested) result.queries[object] = cleanupQuery(object, tag);
  if (!api) {
    if (!options.dryRun) {
      throw new Error(
        "No Salesforce connection is configured, so tagged test data cannot be cleaned up. Set the auth environment variables (see docs/ci) or use --dry-run to see the cleanup queries.",
      );
    }
    return result;
  }
  const batchSize = validateBatchSize(options.batchSize);
  for (const object of requested) {
    const soql = result.queries[object];
    // One object's query error must not abort cleanup of the others
    // (live proof 2026-12-19).
    let rows: Array<Record<string, unknown>>;
    try {
      rows = api.queryAll
        ? await api.queryAll(soql)
        : (await api.query(soql)).records;
    } catch (error) {
      result.found[object] = 0;
      result.failures.push({
        id: object,
        message:
          `Could not search ${object} for tag "${tag}": ` +
          (error instanceof Error ? error.message : String(error)),
      });
      continue;
    }
    const ids = rows
      .map((r) => r.Id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    result.found[object] = ids.length;
    if (options.dryRun) continue;
    for (const batch of batches(ids, batchSize)) {
      if (api.deleteRecords) {
        const results = await api.deleteRecords(batch);
        results.forEach((r, i) => {
          if (r.success) result.deletedIds.push(r.id ?? batch[i]);
          else {
            result.failures.push({
              id: r.id ?? batch[i],
              message:
                r.errors.map((e) => e.message).join("; ") ||
                "Salesforce did not delete this record and gave no reason.",
            });
          }
        });
      } else if (api.deleteRecord) {
        for (const id of batch) {
          try {
            await api.deleteRecord(object, id);
            result.deletedIds.push(id);
          } catch (error) {
            result.failures.push({
              id,
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
      } else {
        throw new Error(
          "The Salesforce API client provided to the data factory cannot delete records (no deleteRecords/deleteRecord).",
        );
      }
    }
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* SQLite data source                                                  */
/* ------------------------------------------------------------------ */

export interface SqliteSourceOptions {
  /** Table to read all rows from. Mutually exclusive with query. */
  table?: string;
  /** A single read-only SELECT statement. */
  query?: string;
  /** Values bound to ? placeholders in the query, in order. */
  parameters?: unknown[];
}

type SqliteDatabase = {
  prepare(sql: string): { all(...params: unknown[]): Array<Record<string, unknown>> };
  close(): void;
};

async function openSqlite(filePath: string): Promise<SqliteDatabase> {
  let DatabaseSync: new (
    path: string,
    options?: { readOnly?: boolean },
  ) => SqliteDatabase;
  try {
    const sqlite = (await import("node:sqlite")) as {
      DatabaseSync: typeof DatabaseSync;
    };
    DatabaseSync = sqlite.DatabaseSync;
  } catch {
    throw new Error(
      "This Node.js runtime does not provide node:sqlite, so SQLite data files cannot be read here. Use Node.js 22.5 or newer, or export the rows to CSV/JSON and use that as the data file.",
    );
  }
  try {
    return new DatabaseSync(filePath, { readOnly: true });
  } catch (error) {
    throw new Error(
      `Could not open SQLite data file "${filePath}": ${error instanceof Error ? error.message : String(error)}. Check the path and that the file is a SQLite database.`,
    );
  }
}

/** Whether this runtime provides the built-in node:sqlite driver. */
export async function sqliteDriverAvailable(): Promise<boolean> {
  try {
    const sqlite = (await import("node:sqlite")) as { DatabaseSync?: unknown };
    return typeof sqlite.DatabaseSync === "function";
  } catch {
    return false;
  }
}

function validateSelect(sql: string): string {
  const cleaned = sql.trim().replace(/;+\s*$/, "");
  if (!/^select\b/i.test(cleaned) || cleaned.includes(";")) {
    throw new Error(
      "SQLite data source queries must be a single read-only SELECT statement, for example: SELECT LastName, Company FROM leads",
    );
  }
  return cleaned;
}

function bindParameters(parameters: unknown[] | undefined): unknown[] {
  if (parameters === undefined) return [];
  if (!Array.isArray(parameters)) {
    throw new Error("SQLite query parameters must be a list of values bound to ? placeholders, in order.");
  }
  return parameters.map((value, i) => {
    if (value === undefined || value === null) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
      return value;
    }
    throw new Error(
      `SQLite query parameter ${i + 1} must be text, a number, true/false, or null; got ${Array.isArray(value) ? "a list" : typeof value}.`,
    );
  });
}

function typedValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  return value;
}

/**
 * Run a single read-only SELECT against a SQLite database file and
 * return typed rows (numbers stay numbers). This is the database
 * driver behind data.databaseQuery steps; the database is opened
 * read-only, so a test can never modify the file it queries.
 */
export async function querySqliteDatabase(
  filePath: string,
  query: string,
  parameters?: unknown[],
): Promise<Array<Record<string, unknown>>> {
  const sql = validateSelect(query);
  const db = await openSqlite(filePath);
  try {
    const rows = db.prepare(sql).all(...bindParameters(parameters));
    return rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typedValue(value)])),
    );
  } catch (error) {
    if (error instanceof Error && /SQLite query parameter/.test(error.message)) throw error;
    throw new Error(
      `SQLite query failed for "${filePath}": ${error instanceof Error ? error.message : String(error)}. Check the table and column names exist in the database.`,
    );
  } finally {
    db.close();
  }
}

/**
 * Read rows from a SQLite database file as string records, the same
 * shape parseCsv produces, so a .db file can drive data iterations
 * exactly like a CSV. Uses node:sqlite; when the runtime does not
 * provide it, fails with a clear message instead of guessing.
 */
export async function readSqliteRows(
  filePath: string,
  options: SqliteSourceOptions = {},
): Promise<Array<Record<string, string>>> {
  if (options.table && options.query) {
    throw new Error("Pass either a SQLite table or a query, not both.");
  }
  let sql: string;
  if (options.query) {
    sql = options.query;
  } else if (options.table) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(options.table)) {
      throw new Error(
        `Invalid SQLite table name "${options.table}". Use a plain table name (letters, digits, underscore), or pass a SELECT query instead.`,
      );
    }
    sql = `SELECT * FROM "${options.table}"`;
  } else {
    throw new Error(
      "A SQLite data file needs a table or query to read. Pass --data-table <table> or --data-query \"SELECT ...\" alongside --data.",
    );
  }
  const rows = await querySqliteDatabase(filePath, sql, options.parameters);
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value === null || value === undefined ? "" : String(value),
      ]),
    ),
  );
}
