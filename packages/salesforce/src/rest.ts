import type {
  GlobalDescribe,
  ObjectDescribe,
} from "./metadata.js";
import type { FetchLike } from "./oauth.js";

export const DEFAULT_SALESFORCE_API_VERSION = "v62.0";

export type AccessTokenProvider =
  | string
  | (() => string | Promise<string>);

export interface SalesforceRestClientOptions {
  instanceUrl: string;
  accessToken: AccessTokenProvider;
  apiVersion?: string;
  fetch?: FetchLike;
}

export interface QueryResult<TRecord = Record<string, unknown>> {
  totalSize: number;
  done: boolean;
  records: TRecord[];
  nextRecordsUrl?: string;
}

export interface CreateRecordResult {
  id: string;
  success: boolean;
  errors: SalesforceRecordError[];
}

/** One result row from a composite sObject collection call. */
export interface CompositeSaveResult {
  id?: string;
  success: boolean;
  errors: SalesforceRecordError[];
}

export interface CompositeRequestInput {
  method: string;
  /** Salesforce REST path, for example /services/data/v62.0/sobjects/Account. */
  url: string;
  referenceId?: string;
  body?: Record<string, unknown>;
}

export interface CompositeSubrequestResult {
  referenceId: string;
  httpStatusCode: number;
  body: unknown;
}

export interface CompositeResult {
  /** True when every subrequest returned a 2xx status. */
  success: boolean;
  results: CompositeSubrequestResult[];
  /** Flattened view for output mapping: <referenceId> -> body, <referenceId>Status -> status code. */
  [key: string]: unknown;
}

export interface ExecuteAnonymousResult {
  compiled: boolean;
  success: boolean;
  compileProblem: string | null;
  exceptionMessage: string | null;
  exceptionStackTrace: string | null;
  line: number;
  column: number;
}

export interface MetadataDeployStatus {
  id: string;
  status: string;
  success: boolean;
  numberComponentsTotal: number;
  numberComponentsDeployed: number;
  numberComponentErrors: number;
  errorMessage: string | null;
  createdDate: string;
  completedDate: string | null;
  [key: string]: unknown;
}

export interface ConvertLeadOptions {
  /** Create an Opportunity on conversion. Defaults to true. */
  createOpportunity?: boolean;
}

export interface ConvertLeadResult {
  leadId: string;
  accountId: string;
  contactId: string;
  /** Present only when an Opportunity was created. */
  opportunityId?: string;
  success: true;
}

export interface SalesforceRecordError {
  message: string;
  errorCode?: string;
  fields?: string[];
}

export class SalesforceRestError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly fields?: string[];
  readonly errors: SalesforceRecordError[];

  constructor(
    message: string,
    options: {
      status: number;
      errorCode?: string;
      fields?: string[];
      errors?: SalesforceRecordError[];
      cause?: unknown;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = "SalesforceRestError";
    this.status = options.status;
    this.errorCode = options.errorCode;
    this.fields = options.fields;
    this.errors = options.errors ?? [];
  }
}

/**
 * Small typed Salesforce REST client. It owns no credentials: callers
 * provide an access token or an async token provider that can refresh.
 */
export class SalesforceRestClient {
  readonly instanceUrl: string;
  readonly apiVersion: string;

  readonly #accessToken: AccessTokenProvider;
  readonly #fetch: FetchLike;

  constructor(options: SalesforceRestClientOptions) {
    this.instanceUrl = normalizeInstanceUrl(options.instanceUrl);
    this.apiVersion = normalizeApiVersion(
      options.apiVersion ?? DEFAULT_SALESFORCE_API_VERSION,
    );
    this.#accessToken = options.accessToken;
    this.#fetch = options.fetch ?? globalThis.fetch;

    if (typeof this.#fetch !== "function") {
      throw new RangeError("No fetch implementation is available.");
    }
  }

  async query<TRecord = Record<string, unknown>>(
    soql: string,
  ): Promise<QueryResult<TRecord>> {
    if (!soql.trim()) {
      throw new RangeError("SOQL query must not be empty.");
    }

    const url = this.#dataUrl("/query");
    url.searchParams.set("q", soql);
    return this.#request<QueryResult<TRecord>>(url, { method: "GET" });
  }

  async createRecord(
    objectApiName: string,
    fields: Record<string, unknown>,
  ): Promise<CreateRecordResult> {
    return this.#request<CreateRecordResult>(
      this.#dataUrl(`/sobjects/${encodeURIComponent(requireName(objectApiName))}`),
      {
        method: "POST",
        body: JSON.stringify(fields),
      },
    );
  }

  async updateRecord(
    objectApiName: string,
    recordId: string,
    fields: Record<string, unknown>,
  ): Promise<void> {
    await this.#request<void>(
      this.#dataUrl(
        `/sobjects/${encodeURIComponent(requireName(objectApiName))}/${encodeURIComponent(requireName(recordId, "recordId"))}`,
      ),
      {
        method: "PATCH",
        body: JSON.stringify(fields),
      },
    );
  }

  async deleteRecord(objectApiName: string, recordId: string): Promise<void> {
    await this.#request<void>(
      this.#dataUrl(
        `/sobjects/${encodeURIComponent(requireName(objectApiName))}/${encodeURIComponent(requireName(recordId, "recordId"))}`,
      ),
      { method: "DELETE" },
    );
  }

  /** Query and follow pagination until every record is collected. */
  async queryAll<TRecord = Record<string, unknown>>(
    soql: string,
  ): Promise<TRecord[]> {
    const first = await this.query<TRecord>(soql);
    const records = [...first.records];
    let next = first.nextRecordsUrl;
    while (next) {
      const page = await this.#request<QueryResult<TRecord>>(
        new URL(next, `${this.instanceUrl}/`),
        { method: "GET" },
      );
      records.push(...page.records);
      next = page.nextRecordsUrl;
    }
    return records;
  }

  /**
   * Create up to 200 records of one object in a single composite
   * sObject collection call. With allOrNone false (the default) each
   * record succeeds or fails independently and the result rows say
   * which, in input order.
   */
  async createRecords(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    options: { allOrNone?: boolean } = {},
  ): Promise<CompositeSaveResult[]> {
    const type = requireName(objectApiName);
    if (records.length === 0) return [];
    if (records.length > 200) {
      throw new RangeError(
        `createRecords accepts at most 200 records per call (got ${records.length}); split the batch.`,
      );
    }
    const results = await this.#request<CompositeSaveResult[]>(
      this.#dataUrl("/composite/sobjects"),
      {
        method: "POST",
        body: JSON.stringify({
          allOrNone: options.allOrNone ?? false,
          records: records.map((fields) => ({
            attributes: { type },
            ...fields,
          })),
        }),
      },
    );
    return normalizeCompositeResults(results, records.length);
  }

  /** Delete up to 200 records by Id in one composite collection call. */
  async deleteRecords(
    recordIds: string[],
    options: { allOrNone?: boolean } = {},
  ): Promise<CompositeSaveResult[]> {
    const ids = recordIds.map((id) => requireName(id, "recordId"));
    if (ids.length === 0) return [];
    if (ids.length > 200) {
      throw new RangeError(
        `deleteRecords accepts at most 200 record ids per call (got ${ids.length}); split the batch.`,
      );
    }
    const url = this.#dataUrl("/composite/sobjects");
    url.searchParams.set("ids", ids.join(","));
    url.searchParams.set("allOrNone", String(options.allOrNone ?? false));
    const results = await this.#request<CompositeSaveResult[]>(url, {
      method: "DELETE",
    });
    return normalizeCompositeResults(results, ids.length);
  }

  /**
   * Convert a Lead into an Account, Contact, and optionally an
   * Opportunity. There is no plain REST convert endpoint, so this uses
   * the documented Tooling API executeAnonymous route with
   * Database.convertLead, then reads the converted ids back with SOQL
   * (executeAnonymous does not return debug output).
   */
  async convertLead(
    leadId: string,
    options: ConvertLeadOptions = {},
  ): Promise<ConvertLeadResult> {
    const id = requireName(leadId, "leadId");
    if (!/^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/.test(id)) {
      throw new SalesforceRestError(
        `"${id}" is not a valid Lead record id, so the Lead cannot be converted.`,
        { status: 400, errorCode: "INVALID_ID" },
      );
    }
    const createOpportunity = options.createOpportunity !== false;
    const apex = [
      "Database.LeadConvert lc = new Database.LeadConvert();",
      `lc.setLeadId('${id}');`,
      "lc.setConvertedStatus([SELECT MasterLabel FROM LeadStatus WHERE IsConverted = true LIMIT 1].MasterLabel);",
      `lc.setDoNotCreateOpportunity(${createOpportunity ? "false" : "true"});`,
      "Database.LeadConvertResult r = Database.convertLead(lc);",
      "if (!r.isSuccess()) { throw new DmlException(r.getErrors()[0].getMessage()); }",
    ].join(" ");
    try {
      await this.executeAnonymous(apex);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message.replace(/^Anonymous Apex (did not compile|failed): /, "")
          : "Salesforce reported an error converting the Lead.";
      throw new SalesforceRestError(`Lead conversion failed: ${detail}`, {
        status: 400,
        errorCode: "LEAD_CONVERT_FAILED",
      });
    }
    const query = await this.query<{
      IsConverted: boolean;
      ConvertedAccountId: string | null;
      ConvertedContactId: string | null;
      ConvertedOpportunityId: string | null;
    }>(
      "SELECT IsConverted, ConvertedAccountId, ConvertedContactId, ConvertedOpportunityId " +
        `FROM Lead WHERE Id = '${id}'`,
    );
    const record = query.records[0];
    if (!record?.IsConverted || !record.ConvertedAccountId || !record.ConvertedContactId) {
      throw new SalesforceRestError(
        "Lead conversion ran but the Lead does not show as converted with an Account and Contact. Check the Lead in the org.",
        { status: 400, errorCode: "LEAD_CONVERT_UNVERIFIED" },
      );
    }
    return {
      leadId: id,
      accountId: record.ConvertedAccountId,
      contactId: record.ConvertedContactId,
      ...(record.ConvertedOpportunityId
        ? { opportunityId: record.ConvertedOpportunityId }
        : {}),
      success: true,
    };
  }

  /**
   * Send several REST subrequests in one composite call
   * (POST /composite, at most 25 subrequests). A failed subrequest
   * fails the call with the reference id, status, and Salesforce
   * message, unless the caller inspects results itself through
   * compositeRaw. With allOrNone, Salesforce rolls every subrequest
   * back when one fails.
   */
  async composite(
    requests: CompositeRequestInput[],
    options: { allOrNone?: boolean } = {},
  ): Promise<CompositeResult> {
    const result = await this.compositeRaw(requests, options);
    const failed = result.results.filter(
      (entry) => entry.httpStatusCode < 200 || entry.httpStatusCode >= 300,
    );
    if (failed.length > 0) {
      const detail = failed
        .map((entry) => {
          const message = compositeErrorMessage(entry.body);
          return `"${entry.referenceId}" returned HTTP ${entry.httpStatusCode}${message ? `: ${message}` : ""}`;
        })
        .join("; ");
      throw new SalesforceRestError(
        `Composite request failed: ${detail}.` +
          (options.allOrNone
            ? " All subrequests were rolled back (allOrNone)."
            : " Earlier subrequests may have succeeded; check the org before retrying."),
        { status: failed[0].httpStatusCode, errorCode: "COMPOSITE_SUBREQUEST_FAILED" },
      );
    }
    return result;
  }

  /** Composite call that returns subrequest results without throwing on a failed subrequest. */
  async compositeRaw(
    requests: CompositeRequestInput[],
    options: { allOrNone?: boolean } = {},
  ): Promise<CompositeResult> {
    if (!Array.isArray(requests) || requests.length === 0) {
      throw new RangeError(
        "A composite request needs at least one subrequest with method and url.",
      );
    }
    if (requests.length > 25) {
      throw new RangeError(
        `A composite request accepts at most 25 subrequests (got ${requests.length}); split it into smaller composite steps.`,
      );
    }
    const seen = new Set<string>();
    const compositeRequest = requests.map((request, index) => {
      const method = String(request.method ?? "").toUpperCase();
      if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(method)) {
        throw new RangeError(
          `Composite subrequest ${index + 1} has method "${String(request.method)}". Use GET, POST, PATCH, PUT, or DELETE.`,
        );
      }
      const url = normalizeCompositeUrl(request.url, index);
      const referenceId = request.referenceId ?? `request${index + 1}`;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(referenceId)) {
        throw new RangeError(
          `Composite referenceId "${referenceId}" must start with a letter or underscore and contain only letters, digits, and underscore.`,
        );
      }
      if (seen.has(referenceId)) {
        throw new RangeError(
          `Composite referenceId "${referenceId}" is used twice; reference ids must be unique.`,
        );
      }
      seen.add(referenceId);
      return {
        method,
        url,
        referenceId,
        ...(request.body !== undefined ? { body: request.body } : {}),
      };
    });
    const payload = await this.#request<{
      compositeResponse?: Array<{
        body?: unknown;
        httpStatusCode?: number;
        referenceId?: string;
      }>;
    }>(this.#dataUrl("/composite"), {
      method: "POST",
      body: JSON.stringify({
        allOrNone: options.allOrNone ?? false,
        compositeRequest,
      }),
    });
    const responses = payload?.compositeResponse;
    if (!Array.isArray(responses) || responses.length !== compositeRequest.length) {
      throw new SalesforceRestError(
        `Salesforce returned an unexpected composite response (${Array.isArray(responses) ? responses.length : "no"} results for ${compositeRequest.length} subrequests). Some subrequests may have succeeded; check the org before retrying.`,
        { status: 200, errorCode: "COMPOSITE_RESULT_MISMATCH" },
      );
    }
    const results: CompositeSubrequestResult[] = responses.map((entry, index) => ({
      referenceId: entry.referenceId ?? compositeRequest[index].referenceId,
      httpStatusCode: entry.httpStatusCode ?? 0,
      body: entry.body ?? null,
    }));
    const flattened: CompositeResult = {
      success: results.every(
        (entry) => entry.httpStatusCode >= 200 && entry.httpStatusCode < 300,
      ),
      results,
    };
    for (const entry of results) {
      flattened[entry.referenceId] = entry.body;
      flattened[`${entry.referenceId}Status`] = entry.httpStatusCode;
      if (isRecord(entry.body)) {
        for (const [key, value] of Object.entries(entry.body)) {
          flattened[`${entry.referenceId}_${key}`] = value;
        }
      }
    }
    return flattened;
  }

  /** Query Tooling API objects (ApexClass, DeployRequest, ...), following pagination. */
  async toolingQuery<TRecord = Record<string, unknown>>(
    soql: string,
  ): Promise<TRecord[]> {
    if (!soql.trim()) {
      throw new RangeError("Tooling query must not be empty.");
    }
    const url = this.#dataUrl("/tooling/query");
    url.searchParams.set("q", soql);
    const first = await this.#request<QueryResult<TRecord>>(url, { method: "GET" });
    const records = [...(first.records ?? [])];
    let next = first.nextRecordsUrl;
    while (next) {
      const page = await this.#request<QueryResult<TRecord>>(
        new URL(next, `${this.instanceUrl}/`),
        { method: "GET" },
      );
      records.push(...(page.records ?? []));
      next = page.nextRecordsUrl;
    }
    return records;
  }

  /** Run a SOSL search (GET /search) and return the matching records. */
  async search<TRecord = Record<string, unknown>>(
    sosl: string,
  ): Promise<TRecord[]> {
    const query = sosl.trim();
    if (!/^find\b/i.test(query)) {
      throw new RangeError(
        'SOSL search must start with FIND, for example: FIND {Acme} IN ALL FIELDS RETURNING Account(Id, Name).',
      );
    }
    const url = this.#dataUrl("/search");
    url.searchParams.set("q", query);
    const payload = await this.#request<
      { searchRecords?: TRecord[] } | TRecord[]
    >(url, { method: "GET" });
    if (Array.isArray(payload)) return payload;
    return payload?.searchRecords ?? [];
  }

  /**
   * Read org API limits (GET /limits). The result keeps the nested
   * Salesforce shape and adds flattened <Limit>Max / <Limit>Remaining
   * values so steps can map them to variables directly.
   */
  async limits(): Promise<Record<string, unknown>> {
    const payload = await this.#request<Record<string, unknown>>(
      this.#dataUrl("/limits"),
      { method: "GET" },
    );
    const flattened: Record<string, unknown> = { ...(payload ?? {}) };
    for (const [name, value] of Object.entries(payload ?? {})) {
      if (isRecord(value)) {
        if (typeof value.Max === "number") flattened[`${name}Max`] = value.Max;
        if (typeof value.Remaining === "number") {
          flattened[`${name}Remaining`] = value.Remaining;
        }
      }
    }
    return flattened;
  }

  /**
   * Run anonymous Apex through the Tooling API. Compile and runtime
   * failures throw with the Salesforce problem message; the Apex body
   * itself is never included in errors or logs.
   */
  async executeAnonymous(apexBody: string): Promise<ExecuteAnonymousResult> {
    if (!apexBody.trim()) {
      throw new RangeError("Anonymous Apex body must not be empty.");
    }
    const url = this.#dataUrl("/tooling/executeAnonymous/");
    url.searchParams.set("anonymousBody", apexBody);
    const exec = await this.#request<Partial<ExecuteAnonymousResult>>(url, {
      method: "GET",
    });
    const result: ExecuteAnonymousResult = {
      compiled: exec?.compiled !== false,
      success: exec?.success !== false,
      compileProblem: exec?.compileProblem ?? null,
      exceptionMessage: exec?.exceptionMessage ?? null,
      exceptionStackTrace: exec?.exceptionStackTrace ?? null,
      line: exec?.line ?? -1,
      column: exec?.column ?? -1,
    };
    if (!result.compiled) {
      throw new SalesforceRestError(
        `Anonymous Apex did not compile: ${result.compileProblem ?? "Salesforce reported a compile problem."}` +
          (result.line > 0 ? ` (line ${result.line}, column ${result.column})` : ""),
        { status: 400, errorCode: "APEX_COMPILE_FAILED" },
      );
    }
    if (!result.success) {
      throw new SalesforceRestError(
        `Anonymous Apex failed: ${result.exceptionMessage ?? "Salesforce reported an Apex exception."}`,
        { status: 400, errorCode: "APEX_EXECUTION_FAILED" },
      );
    }
    return result;
  }

  /**
   * Call a static Apex method through anonymous Apex. With no
   * parameters the method must take no arguments; with parameters it
   * must accept one Map<String, String> of the parameter values.
   */
  async executeApexMethod(
    className: string,
    method: string | undefined,
    parameters: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const classRef = requireApexIdentifier(className, "Apex class name", true);
    if (!method || !method.trim()) {
      throw new RangeError(
        `Running Apex class "${classRef}" needs a method name: set the step's method to a static method on the class.`,
      );
    }
    const methodRef = requireApexIdentifier(method, "Apex method name", false);
    const entries = Object.entries(parameters);
    let apex: string;
    if (entries.length === 0) {
      apex = `${classRef}.${methodRef}();`;
    } else {
      const pairs = entries
        .map(
          ([key, value]) =>
            `'${escapeApexString(key)}' => '${escapeApexString(String(value ?? ""))}'`,
        )
        .join(", ");
      apex =
        `Map<String, String> orgSaathiParams = new Map<String, String>{ ${pairs} }; ` +
        `${classRef}.${methodRef}(orgSaathiParams);`;
    }
    try {
      const result = await this.executeAnonymous(apex);
      return {
        success: true,
        compiled: result.compiled,
        className: classRef,
        method: methodRef,
      };
    } catch (error) {
      if (error instanceof SalesforceRestError && error.errorCode === "APEX_COMPILE_FAILED") {
        throw new SalesforceRestError(
          `${error.message} Check that ${classRef}.${methodRef} exists, is static, and ` +
            (entries.length === 0
              ? "takes no arguments (or add parameters to pass a Map<String, String>)."
              : "accepts one Map<String, String> argument."),
          { status: error.status, errorCode: error.errorCode },
        );
      }
      throw error;
    }
  }

  /**
   * Check a metadata deployment through the Tooling API DeployRequest
   * object. Without a deploy id, the most recent deployment is used.
   */
  async metadataDeployStatus(
    deployId?: string,
  ): Promise<MetadataDeployStatus> {
    const fields =
      "Id, Status, Success, NumberComponentsTotal, NumberComponentsDeployed, " +
      "NumberComponentErrors, ErrorMessage, CreatedDate, CompletedDate";
    let where = "";
    if (deployId !== undefined && deployId.trim() !== "") {
      const id = deployId.trim();
      if (!/^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/.test(id)) {
        throw new RangeError(
          `"${id}" is not a valid metadata deployment id. Use the 15 or 18 character deploy id, or leave it empty for the latest deployment.`,
        );
      }
      where = ` WHERE Id = '${id}'`;
    }
    const records = await this.toolingQuery<Record<string, unknown>>(
      `SELECT ${fields} FROM DeployRequest${where} ORDER BY CreatedDate DESC LIMIT 1`,
    );
    const record = records[0];
    if (!record) {
      throw new SalesforceRestError(
        deployId
          ? `Metadata deployment "${deployId}" was not found in this org. Check the deploy id and that the deployment ran in this org.`
          : "No metadata deployments were found in this org, so there is no deployment status to check.",
        { status: 404, errorCode: "DEPLOY_NOT_FOUND" },
      );
    }
    return {
      ...record,
      id: String(record.Id ?? ""),
      status: String(record.Status ?? ""),
      success: record.Success === true,
      numberComponentsTotal: Number(record.NumberComponentsTotal ?? 0),
      numberComponentsDeployed: Number(record.NumberComponentsDeployed ?? 0),
      numberComponentErrors: Number(record.NumberComponentErrors ?? 0),
      errorMessage:
        typeof record.ErrorMessage === "string" ? record.ErrorMessage : null,
      createdDate: String(record.CreatedDate ?? ""),
      completedDate:
        typeof record.CompletedDate === "string" ? record.CompletedDate : null,
    };
  }


  async describeGlobal(): Promise<GlobalDescribe> {
    return this.#request<GlobalDescribe>(this.#dataUrl("/sobjects"), {
      method: "GET",
    });
  }

  async describeObject(objectApiName: string): Promise<ObjectDescribe> {
    return this.#request<ObjectDescribe>(
      this.#dataUrl(
        `/sobjects/${encodeURIComponent(requireName(objectApiName))}/describe`,
      ),
      { method: "GET" },
    );
  }

  #dataUrl(path: string): URL {
    return new URL(
      `/services/data/${this.apiVersion}${path}`,
      `${this.instanceUrl}/`,
    );
  }

  async #request<T>(url: URL, init: RequestInit): Promise<T> {
    const accessToken =
      typeof this.#accessToken === "function"
        ? await this.#accessToken()
        : this.#accessToken;

    if (!accessToken.trim()) {
      throw new SalesforceRestError(
        "No Salesforce access token is available. Connect the org again.",
        { status: 401, errorCode: "INVALID_SESSION_ID" },
      );
    }

    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    headers.set("Authorization", `Bearer ${accessToken}`);
    if (init.body !== undefined) {
      headers.set("Content-Type", "application/json");
    }

    let response: Response;
    try {
      response = await this.#fetch(url, { ...init, headers });
    } catch (cause) {
      throw new SalesforceRestError(
        "Could not reach Salesforce. Check the network connection and try again.",
        { status: 0, errorCode: "NETWORK_ERROR", cause },
      );
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const payload = await readJson(response);

    if (!response.ok) {
      throw mapRestError(response.status, payload);
    }

    return payload as T;
  }
}

function normalizeCompositeUrl(url: unknown, index: number): string {
  const value = typeof url === "string" ? url.trim() : "";
  if (!value) {
    throw new RangeError(
      `Composite subrequest ${index + 1} needs a url, for example "/services/data/${DEFAULT_SALESFORCE_API_VERSION}/sobjects/Account".`,
    );
  }
  if (/^https?:\/\//i.test(value)) {
    throw new RangeError(
      `Composite subrequest ${index + 1} url must be a Salesforce REST path on the connected org, not a full web address: "${value}".`,
    );
  }
  return value.startsWith("/") ? value : `/${value}`;
}

function compositeErrorMessage(body: unknown): string | undefined {
  const errors = parseRecordErrors(body);
  return errors[0]?.message;
}

function requireApexIdentifier(
  value: string,
  label: string,
  allowNamespace: boolean,
): string {
  const trimmed = String(value ?? "").trim();
  const pattern = allowNamespace
    ? /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/
    : /^[A-Za-z_][A-Za-z0-9_]*$/;
  if (!pattern.test(trimmed)) {
    throw new RangeError(
      `${label} "${trimmed}" is not a valid Apex name. Use letters, digits, and underscore` +
        (allowNamespace ? ", with a dot for a namespace prefix." : "."),
    );
  }
  return trimmed;
}

function escapeApexString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function normalizeCompositeResults(
  results: CompositeSaveResult[] | undefined,
  expected: number,
): CompositeSaveResult[] {
  if (!Array.isArray(results) || results.length !== expected) {
    throw new SalesforceRestError(
      `Salesforce returned an unexpected composite result (${Array.isArray(results) ? results.length : "no"} rows for ${expected} records). Some records may or may not have been saved; query before retrying.`,
      { status: 200, errorCode: "COMPOSITE_RESULT_MISMATCH" },
    );
  }
  return results.map((r) => ({
    id: r.id,
    success: Boolean(r.success),
    errors: Array.isArray(r.errors) ? r.errors : [],
  }));
}

function mapRestError(status: number, payload: unknown): SalesforceRestError {
  const errors = parseRecordErrors(payload);
  const first = errors[0];

  if (status === 401) {
    return new SalesforceRestError(
      "The Salesforce session has expired or was revoked. Connect the org again.",
      {
        status,
        errorCode: first?.errorCode ?? "INVALID_SESSION_ID",
        fields: first?.fields,
        errors,
      },
    );
  }

  return new SalesforceRestError(
    first?.message ?? `Salesforce request failed with HTTP ${status}.`,
    {
      status,
      errorCode: first?.errorCode,
      fields: first?.fields,
      errors,
    },
  );
}

function parseRecordErrors(payload: unknown): SalesforceRecordError[] {
  const candidates = Array.isArray(payload) ? payload : [payload];
  const errors: SalesforceRecordError[] = [];

  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;

    const message =
      stringValue(candidate.message) ??
      stringValue(candidate.error_description) ??
      stringValue(candidate.error);
    if (!message) continue;

    errors.push({
      message,
      errorCode:
        stringValue(candidate.errorCode) ?? stringValue(candidate.error),
      fields: Array.isArray(candidate.fields)
        ? candidate.fields.filter(
            (field): field is string => typeof field === "string",
          )
        : undefined,
    });
  }

  return errors;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function normalizeInstanceUrl(instanceUrl: string): string {
  const url = new URL(instanceUrl);
  if (
    url.protocol !== "https:" &&
    url.hostname !== "127.0.0.1" &&
    url.hostname !== "localhost"
  ) {
    throw new RangeError("Salesforce instance URL must use HTTPS.");
  }
  return url.origin;
}

function normalizeApiVersion(apiVersion: string): string {
  const normalized = apiVersion.trim().replace(/^\/+|\/+$/g, "");
  if (!/^v\d+\.\d+$/.test(normalized)) {
    throw new RangeError("Salesforce API version must look like v62.0.");
  }
  return normalized;
}

function requireName(value: string, name = "objectApiName"): string {
  if (!value.trim()) {
    throw new RangeError(`${name} must not be empty.`);
  }
  return value.trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
