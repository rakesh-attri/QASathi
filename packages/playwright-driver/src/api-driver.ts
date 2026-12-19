import type { ApiDriver } from "@orgsaathi/runner";
import type { SalesforceRestClient } from "@orgsaathi/salesforce";

/**
 * Runner ApiDriver backed by the OrgSaathi Salesforce REST client.
 * Assertions on SOQL results are handled by the Runner engine.
 */
export class SalesforceApiDriver implements ApiDriver {
  readonly #client: SalesforceRestClient;

  constructor(client: SalesforceRestClient) {
    this.#client = client;
  }

  async create(
    object: string,
    fields: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const result = await this.#client.createRecord(object, fields);
    return { ...fields, id: result.id, success: result.success };
  }

  async update(
    object: string,
    id: string,
    fields: Record<string, string>,
  ): Promise<void> {
    await this.#client.updateRecord(object, id, fields);
  }

  async delete(object: string, id: string): Promise<void> {
    await this.#client.deleteRecord(object, id);
  }

  async convertLead(
    leadId: string,
    options: { createOpportunity: boolean },
  ): Promise<Record<string, unknown>> {
    const result = await this.#client.convertLead(leadId, options);
    return { ...result };
  }


  async read(
    object: string,
    recordId: string,
    fields?: string[],
  ): Promise<Record<string, unknown>> {
    const selected = fields && fields.length > 0 ? fields.join(", ") : "FIELDS(ALL)";
    const result = await this.#client.query(
      `SELECT ${selected} FROM ${object} WHERE Id = '${escapeSoql(recordId)}' LIMIT 1`,
    );
    const record = result.records[0];
    if (!record) {
      throw new Error(`${object} record ${recordId} was not found through the API. It may have been deleted or is not visible to this user.`);
    }
    return { ...record, id: record.Id ?? recordId };
  }

  async upsert(
    object: string,
    externalIdField: string,
    fields: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const externalValue = fields[externalIdField];
    if (externalValue === undefined || externalValue === "") {
      throw new Error(`Upsert needs a value for the external id field "${externalIdField}" in fields.`);
    }
    const existing = await this.#client.query(
      `SELECT Id FROM ${object} WHERE ${externalIdField} = '${escapeSoql(String(externalValue))}' LIMIT 1`,
    );
    const found = existing.records[0];
    if (found?.Id) {
      const { [externalIdField]: _ignored, ...rest } = fields;
      await this.#client.updateRecord(object, String(found.Id), rest);
      return { ...fields, id: found.Id, created: false };
    }
    const created = await this.create(object, fields);
    return { ...created, created: true };
  }

  async describe(object: string): Promise<Record<string, unknown>> {
    const describe = await this.#client.describeObject(object) as unknown as {
      name: string; label: string; fields?: Array<{ name: string }>;
    };
    return {
      name: describe.name,
      label: describe.label,
      fieldCount: describe.fields?.length ?? 0,
      fields: (describe.fields ?? []).map((f) => f.name).join(","),
    };
  }

  async cloneRecord(
    object: string,
    recordId: string,
    fields?: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const source = await this.read(object, recordId);
    const systemFields = new Set([
      "Id", "id", "attributes", "CreatedDate", "CreatedById", "LastModifiedDate",
      "LastModifiedById", "SystemModstamp", "IsDeleted", "LastActivityDate",
      "LastViewedDate", "LastReferencedDate",
    ]);
    const copy: Record<string, string> = {};
    for (const [key, value] of Object.entries(source)) {
      if (systemFields.has(key) || value === null || typeof value === "object") continue;
      copy[key] = String(value);
    }
    return this.create(object, { ...copy, ...(fields ?? {}) });
  }

  async soql(query: string): Promise<Array<Record<string, unknown>>> {
    const result = await this.#client.query(query);
    return result.records;
  }

  async composite(
    requests: Array<Record<string, unknown>>,
    options?: { allOrNone?: boolean },
  ): Promise<Record<string, unknown>> {
    return this.#client.composite(
      requests as unknown as Parameters<SalesforceRestClient["composite"]>[0],
      options,
    ) as Promise<Record<string, unknown>>;
  }

  async toolingQuery(query: string): Promise<Array<Record<string, unknown>>> {
    return this.#client.toolingQuery(query);
  }

  async search(query: string): Promise<Array<Record<string, unknown>>> {
    return this.#client.search(query);
  }

  async limits(): Promise<Record<string, unknown>> {
    return this.#client.limits();
  }

  async apex(
    className: string,
    method: string | undefined,
    parameters: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.#client.executeApexMethod(className, method, parameters);
  }

  async metadataDeployCheck(
    deployId?: string,
  ): Promise<Record<string, unknown>> {
    return this.#client.metadataDeployStatus(deployId) as unknown as Promise<
      Record<string, unknown>
    >;
  }
}

function escapeSoql(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
