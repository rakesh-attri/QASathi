// Unit tests for the Electron runner driver's lookup helpers
// (compiled main-process code; pretest builds it). Live proof
// 2026-12-19: searching the full record name returned no results
// while a prefix returned the row at once, and closed picklists
// polluted the visible-options list with "--None--".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  chooseLookupOption,
  formatDateForField,
  lookupSearchTexts,
} = require('../dist-electron/services/electron-ui-driver.js');

test('lookupSearchTexts searches the distinctive token first, then a prefix, then the full name', () => {
  assert.deepEqual(lookupSearchTexts('Wave1A Account 855077'), [
    'Account 855077',
    'Wave1A Account',
    'Account',
    'Wave1A Account 855077',
  ]);
  assert.deepEqual(lookupSearchTexts('Acme Corp'), ['Acme', 'Acme Corp']);
  assert.deepEqual(lookupSearchTexts('Acme'), ['Acme']);
});

test('lookupSearchTexts respects an explicit search text', () => {
  assert.deepEqual(lookupSearchTexts('Acme Corp', 'Acme'), ['Acme']);
  assert.deepEqual(lookupSearchTexts('Acme Corp', 'Acme Corp'), [
    'Acme',
    'Acme Corp',
  ]);
});

test('chooseLookupOption picks the exact result over lookalikes', () => {
  const texts = [
    'Search Show more results for "Wave1A Account"',
    'Wave1A Account 855077',
    'Wave1A Account 855078',
    'Add New Account',
  ];
  assert.deepEqual(chooseLookupOption(texts, 'Wave1A Account 855077'), {
    ok: true,
    index: 1,
  });
});

test('chooseLookupOption reports a miss with the visible options', () => {
  const miss = chooseLookupOption(['Add New Account'], 'Wave1A Account 855077');
  assert.equal(miss.ok, false);
  assert.match(miss.error, /was not found\. Visible options: "Add New Account"/);
  const none = chooseLookupOption([], 'Acme Corp');
  assert.equal(none.ok, false);
  assert.match(none.error, /Visible options: \(none\)/);
});

test('chooseLookupOption refuses an ambiguous contains match', () => {
  const ambiguous = chooseLookupOption(
    ['Acme Corp East', 'Acme Corp West'],
    'Acme Corp',
    'contains',
  );
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.error, /matches 2 results/);
  assert.deepEqual(
    chooseLookupOption(['Acme Corp East'], 'Acme Corp', 'contains'),
    { ok: true, index: 0 },
  );
});

test('formatDateForField follows the org format hint', () => {
  assert.equal(formatDateForField('2027-02-15', 'Format: 31/12/2024'), '15/02/2027');
  assert.equal(formatDateForField('2027-02-15', 'Format: 12/31/2024'), '02/15/2027');
  assert.equal(formatDateForField('2027-02-15', 'dd/mm/yyyy'), '15/02/2027');
  assert.equal(formatDateForField('2027-02-15', ''), '2027-02-15');
  assert.equal(formatDateForField('15/02/2027', '31/12/2024'), '15/02/2027');
});
