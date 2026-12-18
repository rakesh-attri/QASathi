'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  MetadataService,
  isDescribableObject,
  isStale,
  orderObjects,
} = require('../dist-electron/services/metadata-service.js');

function summary(name, extra = {}) {
  return { name, label: name, custom: name.endsWith('__c'), queryable: true, createable: true, updateable: true, ...extra };
}

function describe(name, fieldCount = 3) {
  return {
    name,
    label: name,
    custom: name.endsWith('__c'),
    createable: true,
    updateable: true,
    queryable: true,
    fields: Array.from({ length: fieldCount }, (_, i) => ({
      name: i === 0 ? 'Id' : `Field${i}__c`,
      label: i === 0 ? `${name} ID` : `Field ${i}`,
      type: i === 0 ? 'id' : 'string',
      nillable: i !== 0,
      createable: i !== 0,
      updateable: i !== 0,
    })),
  };
}

function memoryStorage() {
  const files = new Map();
  return {
    load: (key) => files.get(key) ?? null,
    save: (key, data) => files.set(key, data),
    peek: () => files,
  };
}

function provider(objectNames, { failOn = new Set(), calls = [] } = {}) {
  return {
    instanceUrl: () => 'https://example.my.salesforce.com',
    describeGlobal: async () => ({ sobjects: objectNames.map((name) => summary(name)) }),
    describeObject: async (name) => {
      calls.push(name);
      if (failOn.has(name)) throw new Error(`describe failed for ${name}`);
      return describe(name);
    },
  };
}

test('refresh fetches in batches, reports progress, and skips noise objects', async () => {
  const progress = [];
  const calls = [];
  const names = [
    'Account', 'Lead', 'Opportunity', 'Contact', 'Case', 'Task', 'Campaign',
    'LeadHistory', 'AccountShare', 'Project__c',
  ];
  const service = new MetadataService({
    provider: provider(names, { calls }),
    storage: memoryStorage(),
    batchSize: 3,
    onProgress: (status) => progress.push({ ...status }),
  });

  const status = await service.refresh();

  assert.equal(status.phase, 'ready');
  assert.equal(status.total, 8); // History and Share shadows filtered out
  assert.equal(status.fetched, 8);
  assert.equal(status.objectCount, 8);
  assert.equal(status.fieldCount, 24);
  assert.equal(status.stale, false);
  assert.ok(status.fetchedAt);
  // Priority objects described first, in batches of 3.
  assert.deepEqual(calls.slice(0, 3), ['Lead', 'Account', 'Contact']);
  const fetching = progress.filter((p) => p.phase === 'fetching');
  assert.ok(fetching.some((p) => p.fetched === 3 && p.total === 8));
  assert.ok(fetching.some((p) => p.fetched === 6));
  assert.equal(progress.at(-1).phase, 'ready');
});

test('partial describe failures are recorded, not fatal', async () => {
  const service = new MetadataService({
    provider: provider(['Lead', 'Account', 'Broken__c'], { failOn: new Set(['Broken__c']) }),
    storage: memoryStorage(),
    batchSize: 2,
  });
  const status = await service.refresh();
  assert.equal(status.phase, 'ready');
  assert.deepEqual(status.failures, ['Broken__c']);
  assert.equal(status.objectCount, 2);
  const payload = service.payload();
  assert.deepEqual(payload.objects.map((o) => o.apiName), ['Lead', 'Account']);
  assert.equal(payload.objects[0].fields[0].apiName, 'Id');
});

test('cache persists keyed by instance and reloads without fetching when fresh', async () => {
  const storage = memoryStorage();
  const first = new MetadataService({
    provider: provider(['Lead', 'Account']),
    storage,
    now: () => Date.parse('2026-12-18T10:00:00Z'),
  });
  await first.refresh();
  assert.equal(storage.peek().size, 1);
  const [key] = [...storage.peek().keys()];
  assert.match(key, /example\.my\.salesforce\.com\|v\d+\.\d+/);

  let describeCalls = 0;
  const second = new MetadataService({
    provider: {
      instanceUrl: () => 'https://example.my.salesforce.com',
      describeGlobal: async () => { describeCalls += 1; return { sobjects: [] }; },
      describeObject: async (name) => { describeCalls += 1; return describe(name); },
    },
    storage,
    now: () => Date.parse('2026-12-18T12:00:00Z'),
  });
  second.autoFetch();
  // Fresh cache loads synchronously; no background fetch is started.
  assert.equal(second.status().phase, 'ready');
  assert.equal(second.status().objectCount, 2);
  assert.equal(second.status().stale, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(describeCalls, 0);
});

test('stale cache triggers a background re-fetch on autoFetch', async () => {
  const storage = memoryStorage();
  const first = new MetadataService({
    provider: provider(['Lead']),
    storage,
    now: () => Date.parse('2026-12-16T10:00:00Z'),
  });
  await first.refresh();

  const calls = [];
  const second = new MetadataService({
    provider: provider(['Lead', 'Account'], { calls }),
    storage,
    now: () => Date.parse('2026-12-18T10:00:00Z'),
  });
  second.autoFetch();
  assert.equal(second.status().stale, true);
  // Wait for the background refresh to land.
  for (let i = 0; i < 50 && second.status().phase !== 'ready'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(second.status().phase, 'ready');
  assert.equal(second.status().objectCount, 2);
  assert.equal(second.status().stale, false);
  assert.deepEqual(calls, ['Lead', 'Account']);
});

test('isStale and object filtering/ordering helpers', () => {
  const now = Date.parse('2026-12-18T10:00:00Z');
  assert.equal(isStale(undefined, now), true);
  assert.equal(isStale('not-a-date', now), true);
  assert.equal(isStale('2026-12-18T09:00:00Z', now), false);
  assert.equal(isStale('2026-12-16T09:00:00Z', now), true);

  assert.equal(isDescribableObject(summary('Lead')), true);
  assert.equal(isDescribableObject(summary('LeadHistory')), false);
  assert.equal(isDescribableObject(summary('AccountShare')), false);
  assert.equal(isDescribableObject(summary('Thing__ChangeEvent')), false);
  assert.equal(isDescribableObject(summary('SetupThing', { queryable: false, createable: false })), false);
  assert.equal(isDescribableObject(summary('Custom__c')), true);

  const ordered = orderObjects([summary('Zebra__c'), summary('Account'), summary('Lead')]);
  assert.deepEqual(ordered.map((o) => o.name), ['Lead', 'Account', 'Zebra__c']);
});

test('refresh without a connection fails with a readable error', async () => {
  const service = new MetadataService({
    provider: {
      instanceUrl: () => undefined,
      describeGlobal: async () => ({ sobjects: [] }),
      describeObject: async (name) => describe(name),
    },
    storage: memoryStorage(),
  });
  await assert.rejects(service.refresh(), /Connect an org first/);
  service.autoFetch(); // no-op, must not throw
  assert.equal(service.status().phase, 'idle');
});
