import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SalesforceRestClient } from "@orgsaathi/salesforce";
import {
  PlaywrightUiDriver,
  SalesforceApiDriver,
  detectPageKind,
  visualforcePageName,
} from "../src/index.js";

test("page kind detection covers Visualforce, Aura, and Lightning", () => {
  assert.equal(detectPageKind("https://example--c.vf.force.com/apex/OrderPage"), "visualforce");
  assert.equal(visualforcePageName("https://example--c.vf.force.com/apex/OrderPage"), "OrderPage");
  assert.equal(detectPageKind("https://example.my.salesforce.com/lightning/o/Lead/list"), "lightning");
  assert.equal(detectPageKind("https://example.my.salesforce.com/lightning/page/home", "$A.get"), "aura");
  assert.equal(detectPageKind("https://example.com/"), "unknown");
});

test("SalesforceApiDriver read/upsert/describe/clone map to REST calls", async () => {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  let upsertQueries = 0;
  const fetchMock = async (url: string | URL, init?: RequestInit) => {
    const u = decodeURIComponent(String(url)).replace(/\+/g, " ");
    calls.push({ url: u, method: init?.method ?? "GET", body: init?.body as string | undefined });
    if (u.includes("/describe")) {
      return Response.json({ name: "Account", label: "Account", fields: [{ name: "Id" }, { name: "Name" }] });
    }
    if (u.includes("/query")) {
      if (u.includes("External_Id__c")) {
        upsertQueries += 1;
        return Response.json(upsertQueries === 1
          ? { totalSize: 1, done: true, records: [{ Id: "001AAA" }] }
          : { totalSize: 0, done: true, records: [] });
      }
      return Response.json({
        totalSize: 1, done: true,
        records: [{ Id: "001AAA", Name: "Acme", Industry: "Banking", CreatedDate: "2026-01-01" }],
      });
    }
    if (init?.method === "POST") return Response.json({ id: "001BBB", success: true, errors: [] });
    return new Response(null, { status: 204 });
  };
  const api = new SalesforceApiDriver(new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com",
    accessToken: "test-token",
    fetch: fetchMock as typeof fetch,
  }));

  const read = await api.read("Account", "001AAA", ["Id", "Name"]);
  assert.equal(read.Name, "Acme");
  assert.match(calls[0].url, /SELECT Id, Name FROM Account/);

  const updated = await api.upsert("Account", "External_Id__c", { External_Id__c: "E1", Name: "Acme 2" });
  assert.equal(updated.id, "001AAA");
  assert.equal(updated.created, false);
  const created = await api.upsert("Account", "External_Id__c", { External_Id__c: "E2", Name: "Beta" });
  assert.equal(created.created, true);
  await assert.rejects(() => api.upsert("Account", "External_Id__c", { Name: "NoExt" }), /external id field/);

  const described = await api.describe("Account");
  assert.equal(described.fieldCount, 2);

  const cloned = await api.cloneRecord("Account", "001AAA", { Name: "Acme Copy" });
  assert.equal(cloned.id, "001BBB");
  const clonePost = calls.filter((c) => c.method === "POST").at(-1);
  assert.match(clonePost?.body ?? "", /Acme Copy/);
  assert.doesNotMatch(clonePost?.body ?? "", /CreatedDate/);
});

const PAGE = `<!doctype html><html><head><title>Wave B</title></head><body>
<h1>Contact New</h1>
<div><label for="account">Account Name</label>
<input id="account" role="combobox" aria-label="Account Name" placeholder="Search Accounts...">
<ul role="listbox" id="account-results" hidden>
  <li role="option">Acme Corp</li><li role="option">Acme Ltd</li><li role="option">Beta Inc</li>
</ul></div>
<div><label for="close-date">Close Date</label><input id="close-date" type="date"></div>
<div><label for="interests">Interests</label>
<select id="interests" multiple><option>Sports</option><option>Music</option><option>Travel</option></select></div>
<div><label><input type="checkbox" id="opted"> Opted Out</label></div>
<div role="switch" aria-checked="false" aria-label="Active Toggle" tabindex="0" id="toggle">Active Toggle</div>
<fieldset><legend>Type</legend>
<label><input type="radio" name="type" value="Customer"> Customer</label>
<label><input type="radio" name="type" value="Partner"> Partner</label></fieldset>
<div><label for="upload">Upload File</label><input id="upload" type="file"></div>
<section class="slds-card"><h2>Contacts (2)</h2>
<table><thead><tr><th>Name</th><th>Industry</th></tr></thead>
<tbody>
<tr><td><a href="#acme">Acme Corp</a></td><td>Banking</td></tr>
<tr><td>Beta Inc</td><td>Retail</td></tr>
</tbody></table>
<button id="related-new">New</button><p id="related-result"></p></section>
<div role="tablist"><button role="tab" id="tab-details">Details</button><button role="tab" id="tab-activity">Activity</button></div>
<p id="status-text">Working</p>
<div id="drag-source" draggable="true">Card A</div><div id="drop-target">Done Column</div>
<p id="drop-result"></p>
<input type="search" placeholder="Search this list..." aria-label="Search this list">
<button title="Select List View" id="list-picker">Select List View</button>
<div id="list-options" hidden><div role="option">All Open Leads</div><div role="option">My Leads</div></div>
<iframe name="vf-frame" srcdoc="<html><body><table><tr><td class='labelCol'><label>Order Number</label></td><td class='dataCol'><input id='order-no'></td></tr></table></body></html>"></iframe>
<script>
  const account = document.getElementById('account');
  const results = document.getElementById('account-results');
  account.addEventListener('input', () => { results.hidden = account.value.length < 2; });
  results.addEventListener('click', (e) => { account.value = e.target.textContent; results.hidden = true; });
  document.getElementById('related-new').addEventListener('click', () => {
    document.getElementById('related-result').textContent = 'Related new clicked';
  });
  const toggle = document.getElementById('toggle');
  toggle.addEventListener('click', () => toggle.setAttribute('aria-checked', toggle.getAttribute('aria-checked') !== 'true'));
  const source = document.getElementById('drag-source');
  const target = document.getElementById('drop-target');
  source.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', 'Card A'));
  target.addEventListener('dragover', (e) => e.preventDefault());
  target.addEventListener('drop', (e) => {
    e.preventDefault();
    document.getElementById('drop-result').textContent = 'Dropped ' + e.dataTransfer.getData('text/plain');
  });
  document.getElementById('list-picker').addEventListener('click', () => {
    document.getElementById('list-options').hidden = false;
  });
</script>
</body></html>`;

let driver: PlaywrightUiDriver;
let launchError: Error | undefined;

before(async () => {
  driver = new PlaywrightUiDriver({ timeoutMs: 8000 });
  try {
    await driver.launch();
    await driver.page.setContent(PAGE);
  } catch (error) {
    launchError = error as Error;
  }
});

after(async () => {
  await driver.close();
});

/**
 * Reset to a fresh copy of the fixture page. A bare second setContent
 * replaces the DOM without re-running the page script, which silently
 * drops the fixture's event listeners (lookup results, related-list
 * button) — navigating via about:blank forces a real document load.
 */
async function resetPage(): Promise<void> {
  await driver.page.goto("about:blank");
  await driver.page.setContent(PAGE);
}

function skipIfNoBrowser(t: { skip: (message: string) => void }): boolean {
  if (launchError) {
    t.skip(`browser unavailable: ${launchError.message.split("\n")[0]}`);
    return true;
  }
  return false;
}

test("lookup selects exact and contains matches, errors list options", async (t) => {
  if (skipIfNoBrowser(t)) return;
  await resetPage();
  await driver.lookup({
    type: "ui.lookup", object: "Contact", field: "AccountId",
    fieldLabel: "Account Name", value: "Beta Inc", searchText: "Beta",
  } as never);
  assert.equal(await driver.page.locator("#account").inputValue(), "Beta Inc");

  await resetPage();
  await assert.rejects(
    () => driver.lookup({
      type: "ui.lookup", object: "Contact", field: "AccountId",
      fieldLabel: "Account Name", value: "Acme", searchText: "Acme", match: "contains",
    } as never),
    /matches 2 results.*Acme Corp.*Acme Ltd/,
  );

  await resetPage();
  await assert.rejects(
    () => driver.lookup({
      type: "ui.lookup", object: "Contact", field: "AccountId",
      fieldLabel: "Account Name", value: "Gamma", searchText: "Acme",
    } as never),
    /Visible options: "Acme Corp", "Acme Ltd", "Beta Inc"/,
  );
});

test("extended UI actions work on a real page", async (t) => {
  if (skipIfNoBrowser(t)) return;
  await resetPage();
  const act = (request: Record<string, unknown>) => driver.performUiAction(request as never);

  const related = await act({ action: "relatedListAssertRow", relatedList: "Contacts", rowText: "Acme Corp" });
  assert.equal(related.visible, true);
  await act({ action: "relatedListAction", relatedList: "Contacts", clickAction: "New" });
  assert.equal(await driver.page.locator("#related-result").textContent(), "Related new clicked");

  const row = await act({ action: "tableRowAssert", rowText: "Acme Corp", column: "Industry" });
  assert.equal(row.visible, true);
  assert.equal(row.value, "Banking");
  await assert.rejects(
    () => act({ action: "tableRowAssert", rowText: "Acme", column: "Nope" }),
    /Column "Nope" was not found.*Name, Industry/,
  );

  await act({ action: "datePicker", object: "Lead", field: "CloseDate", fieldLabel: "Close Date", value: "2027-01-31" });
  assert.equal(await driver.page.locator("#close-date").inputValue(), "2027-01-31");
  await assert.rejects(
    () => act({ action: "datePicker", fieldLabel: "Close Date", value: "31/01/2027" }),
    /YYYY-MM-DD/,
  );

  await act({ action: "multiSelect", fieldLabel: "Interests", values: ["Sports", "Travel"] });
  const selected = await driver.page.locator("#interests").evaluate(
    (el) => [...(el as unknown as { selectedOptions: Array<{ text: string }> }).selectedOptions].map((o) => o.text),
  );
  assert.deepEqual(selected, ["Sports", "Travel"]);

  await act({ action: "setChecked", label: "Opted Out", checked: true });
  assert.equal((await act({ action: "assertChecked", label: "Opted Out", checked: true })).checked, true);
  await act({ action: "setChecked", label: "Active Toggle", checked: true });
  assert.equal(await driver.page.locator("#toggle").getAttribute("aria-checked"), "true");

  await act({ action: "selectRadio", label: "Type", value: "Partner" });
  assert.equal(await driver.page.locator('input[value="Partner"]').isChecked(), true);
  await assert.rejects(
    () => act({ action: "selectRadio", value: "Vendor" }),
    /Radio option "Vendor" was not found/,
  );

  const dir = await mkdtemp(join(tmpdir(), "orgsaathi-upload-"));
  const file = join(dir, "note.txt");
  await writeFile(file, "hello");
  await act({ action: "fileUpload", label: "Upload File", path: file });
  const uploaded = await driver.page.locator("#upload").evaluate(
    (el) => (el as unknown as { files?: Array<{ name: string }> }).files?.[0]?.name,
  );
  assert.equal(uploaded, "note.txt");
  await assert.rejects(
    () => act({ action: "fileUpload", label: "Upload File", path: join(dir, "missing.txt") }),
    /Could not upload/,
  );

  await act({ action: "dragDrop", sourceLabel: "Card A", targetLabel: "Done Column" });
  assert.match((await driver.page.locator("#drop-result").textContent()) ?? "", /Dropped Card A/);

  await act({ action: "hover", label: "Details" });
  await act({ action: "selectTab", label: "Activity" });
  await act({ action: "scrollTo", label: "Working" });
  await act({ action: "keyboard", key: "Tab" });
  assert.equal((await act({ action: "waitForText", text: "Working" })).visible, true);
  assert.equal((await act({ action: "assertVisible", label: "Working" })).visible, true);
  assert.equal((await act({ action: "assertHidden", label: "No Such Thing" })).visible, false);
  assert.equal((await act({ action: "getText", label: "Working" })).text, "Working");
  assert.equal((await act({ action: "assertText", text: "Contact New" })).visible, true);
  assert.ok((await act({ action: "assertUrl" })).url?.startsWith("about:"));

  await act({ action: "listViewSearch", searchText: "Acme" });
  assert.equal(await driver.page.locator('input[type="search"]').inputValue(), "Acme");
  await act({ action: "listViewSelect", listView: "All Open Leads" });
});

test("frame switch reaches Visualforce-style label pairing inside an iframe", async (t) => {
  if (skipIfNoBrowser(t)) return;
  await resetPage();
  await driver.performUiAction({ action: "frameSwitch", frame: "vf-frame" } as never);
  await driver.setField({
    type: "ui.setField", field: "OrderNumber__c", label: "Order Number", value: "ORD-1",
  } as never);
  const value = await driver.readField({
    type: "ui.assert", field: "OrderNumber__c", label: "Order Number", expected: "ORD-1",
  } as never);
  assert.equal(value, "ORD-1");
  await driver.performUiAction({ action: "frameSwitch", frame: "main" } as never);
  await assert.rejects(
    () => driver.performUiAction({ action: "frameSwitch", frame: "no-such-frame" } as never),
    /Frame "no-such-frame" was not found.*Available frames/,
  );
});

test("SalesforceApiDriver delegates composite/tooling/search/limits/apex/deploy check", async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const fetchMock = async (url: string | URL, init?: RequestInit) => {
    const u = decodeURIComponent(String(url)).replace(/\+/g, " ");
    calls.push({ url: u, method: init?.method ?? "GET" });
    if (u.includes("/composite")) {
      return Response.json({
        compositeResponse: [
          { body: { id: "001AAA" }, httpStatusCode: 201, referenceId: "ref0" },
        ],
      });
    }
    if (u.includes("/tooling/executeAnonymous")) {
      return Response.json({ compiled: true, success: true });
    }
    if (u.includes("/tooling/query")) {
      return Response.json({
        totalSize: 1,
        done: true,
        records: [{ Id: "0AfAAA", Status: "Succeeded", Success: true }],
      });
    }
    if (u.includes("/search")) {
      return Response.json({ searchRecords: [{ Id: "001AAA", Name: "Acme" }] });
    }
    if (u.includes("/limits")) {
      return Response.json({ DailyApiRequests: { Max: 15000, Remaining: 14900 } });
    }
    return new Response(null, { status: 404 });
  };
  const api = new SalesforceApiDriver(new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com",
    accessToken: "test-token",
    fetch: fetchMock as typeof fetch,
  }));

  const composite = await api.composite(
    [{ method: "POST", url: "/services/data/v62.0/sobjects/Account", body: { Name: "Acme" } }],
    { allOrNone: true },
  );
  assert.ok(JSON.stringify(composite).includes("001AAA"));

  const tooling = await api.toolingQuery("SELECT Id FROM ApexClass");
  assert.equal(tooling[0].Status, "Succeeded");

  const found = await api.search("FIND {Acme} IN ALL FIELDS RETURNING Account(Id, Name)");
  assert.equal(found[0].Name, "Acme");

  const limits = await api.limits();
  assert.equal(limits.DailyApiRequestsRemaining, 14900);

  const apex = await api.apex("LeadTestHelper", "seed", {});
  assert.equal(apex.success, true);
  assert.equal(apex.method, "seed");

  const deploy = await api.metadataDeployCheck();
  assert.equal(deploy.status, "Succeeded");

  assert.ok(calls.some((c) => c.url.includes("/composite") && c.method === "POST"));
  assert.ok(calls.some((c) => c.url.includes("/tooling/query")));
  assert.ok(calls.some((c) => c.url.includes("/search")));
  assert.ok(calls.some((c) => c.url.includes("/limits")));
  assert.ok(calls.some((c) => c.url.includes("/tooling/executeAnonymous")));
});
