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

  async soql(query: string): Promise<Array<Record<string, unknown>>> {
    const result = await this.#client.query(query);
    return result.records;
  }
}
