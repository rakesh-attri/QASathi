import type { ApiDriver } from "./types.js";

/**
 * Structural view of the Salesforce REST client (@orgsaathi/salesforce)
 * the Runner's API driver needs. The Runner stays dependency-free:
 * callers pass a SalesforceRestClient (or a test fake with the same
 * shape) and get a complete ApiDriver for every API step type.
 */
export interface SalesforceClientLike {
  createRecord(
    object: string,
    fields: Record<string, unknown>,
  ): Promise<{ id: string; success: boolean }>;
  updateRecord(
    object: string,
    recordId: string,
    fields: Record<string, unknown>,
  ): Promise<void>;
  deleteRecord(object: string, recordId: string): Promise<void>;
  query(
    soql: string,
  ): Promise<{ records: Array<Record<string, unknown>> }>;
  convertLead(
    leadId: string,
    options: { createOpportunity: boolean },
  ): Promise<Record<string, unknown>>;
  describeObject(object: string): Promise<{
    name: string;
    label: string;
    fields?: Array<{ name: string }>;
  }>;
  composite(
    requests: Array<Record<string, unknown>>,
    options?: { allOrNone?: boolean },
  ): Promise<Record<string, unknown>>;
  toolingQuery(query: string): Promise<Array<Record<string, unknown>>>;
  search(query: string): Promise<Array<Record<string, unknown>>>;
  limits(): Promise<Record<string, unknown>>;
  executeApexMethod(
    className: string,
    method: string | undefined,
    parameters: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  metadataDeployStatus(
    deployId?: string,
  ): Promise<Record<string, unknown>>;
}

/**
 * Complete ApiDriver backed by a Salesforce REST client: CRUD, SOQL,
 * Lead conversion, upsert, clone, describe, composite requests,
 * Tooling queries, SOSL search, org limits, anonymous Apex method
 * calls, and metadata deployment checks. Assertions on results are
 * handled by the Runner engine.
 */
export function createSalesforceApiDriver(
  client: SalesforceClientLike,
): ApiDriver {
  const driver: ApiDriver = {
    async create(object, fields) {
      const result = await client.createRecord(object, fields);
      return { ...fields, id: result.id, success: result.success };
    },

    async update(object, id, fields) {
      await client.updateRecord(object, id, fields);
    },

    async delete(object, id) {
      await client.deleteRecord(object, id);
    },

    async soql(query) {
      const result = await client.query(query);
      return result.records;
    },

    async convertLead(leadId, options) {
      const result = await client.convertLead(leadId, options);
      return { ...result };
    },

    async read(object, recordId, fields) {
      const selected =
        fields && fields.length > 0 ? fields.join(", ") : "FIELDS(ALL)";
      const result = await client.query(
        `SELECT ${selected} FROM ${object} WHERE Id = '${escapeSoql(recordId)}' LIMIT 1`,
      );
      const record = result.records[0];
      if (!record) {
        throw new Error(
          `${object} record ${recordId} was not found through the API. It may have been deleted or is not visible to this user.`,
        );
      }
      return { ...record, id: record.Id ?? recordId };
    },

    async upsert(object, externalIdField, fields) {
      const externalValue = fields[externalIdField];
      if (externalValue === undefined || externalValue === "") {
        throw new Error(
          `Upsert needs a value for the external id field "${externalIdField}" in fields.`,
        );
      }
      const existing = await client.query(
        `SELECT Id FROM ${object} WHERE ${externalIdField} = '${escapeSoql(String(externalValue))}' LIMIT 1`,
      );
      const found = existing.records[0];
      if (found?.Id) {
        const { [externalIdField]: _ignored, ...rest } = fields;
        await client.updateRecord(object, String(found.Id), rest);
        return { ...fields, id: found.Id, created: false };
      }
      const created = await driver.create(object, fields);
      return { ...created, created: true };
    },

    async describe(object) {
      const describe = await client.describeObject(object);
      return {
        name: describe.name,
        label: describe.label,
        fieldCount: describe.fields?.length ?? 0,
        fields: (describe.fields ?? []).map((f) => f.name).join(","),
      };
    },

    async cloneRecord(object, recordId, fields) {
      const source = await driver.read!(object, recordId);
      const systemFields = new Set([
        "Id", "id", "attributes", "CreatedDate", "CreatedById",
        "LastModifiedDate", "LastModifiedById", "SystemModstamp",
        "IsDeleted", "LastActivityDate", "LastViewedDate",
        "LastReferencedDate",
      ]);
      const copy: Record<string, string> = {};
      for (const [key, value] of Object.entries(source)) {
        if (systemFields.has(key) || value === null || typeof value === "object") {
          continue;
        }
        copy[key] = String(value);
      }
      return driver.create(object, { ...copy, ...(fields ?? {}) });
    },

    async composite(requests, options) {
      return client.composite(requests, options);
    },

    async toolingQuery(query) {
      return client.toolingQuery(query);
    },

    async search(query) {
      return client.search(query);
    },

    async limits() {
      return client.limits();
    },

    async apex(className, method, parameters) {
      return client.executeApexMethod(className, method, parameters);
    },

    async metadataDeployCheck(deployId) {
      return client.metadataDeployStatus(deployId);
    },
  };
  return driver;
}

function escapeSoql(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
