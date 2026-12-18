import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { listExcelSheets, parseXlsx, runTestCase, type Drivers } from "../src/index.js";

const bytes = readFileSync(new URL("./fixtures/leads.xlsx", import.meta.url));

test("parseXlsx reads shared strings, numbers and booleans as rows", () => {
  assert.deepEqual(listExcelSheets(bytes), ["Leads", "Accounts"]);
  const rows = parseXlsx(bytes);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    LastName: "Sharma", Company: "Acme & Co", Status: "New", Score: "42", Active: "true",
  });
  assert.equal(rows[1].Score, "7.5");
  assert.equal(rows[1].Active, "false");
});

test("parseXlsx selects a named sheet and errors readably", () => {
  assert.deepEqual(parseXlsx(bytes, "Accounts"), [{ Name: "Acme", Industry: "Tech" }]);
  assert.throws(() => parseXlsx(bytes, "Nope"), /Sheet "Nope" was not found.*Leads, Accounts/);
  assert.throws(() => parseXlsx(new Uint8Array([1, 2, 3])), /Not a valid \.xlsx/);
});

test("data.readExcel step feeds forEach like CSV", async () => {
  const set: string[] = [];
  const drivers: Drivers = {
    ui: {
      async setField(step) { set.push(`${step.field}=${step.value}`); },
      async click() {},
      async readField() { return ""; },
    },
    api: {
      async create(_o, fields) { return { ...fields, id: "1" }; },
      async update() {}, async delete() {}, async soql() { return []; },
    },
  };
  const report = await runTestCase(
    {
      formatVersion: 1, name: "Excel driven",
      steps: [
        { type: "data.readExcel", path: "leads.xlsx", outputVariable: "Rows" },
        {
          type: "control.forEach", items: "{Rows}", itemVariable: "Row",
          children: [{ type: "ui.setField", object: "Lead", field: "LastName", value: "{LastName}" }],
        },
        { type: "assert.count", variable: "Rows", equals: 2 },
      ] as never,
    },
    drivers,
    { readBinaryFile: () => bytes },
  );
  assert.equal(report.status, "passed", JSON.stringify(report.results));
  assert.deepEqual(set, ["LastName=Sharma", "LastName=Patel"]);
});
