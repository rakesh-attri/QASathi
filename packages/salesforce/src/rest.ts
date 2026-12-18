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
    const url = this.#dataUrl("/tooling/executeAnonymous/");
    url.searchParams.set("anonymousBody", apex);
    const exec = await this.#request<{
      compiled?: boolean;
      success?: boolean;
      compileProblem?: string | null;
      exceptionMessage?: string | null;
    }>(url, { method: "GET" });
    if (exec?.compiled === false || exec?.success === false) {
      throw new SalesforceRestError(
        `Lead conversion failed: ${exec.exceptionMessage ?? exec.compileProblem ?? "Salesforce reported an error converting the Lead."}`,
        { status: 400, errorCode: "LEAD_CONVERT_FAILED" },
      );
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
