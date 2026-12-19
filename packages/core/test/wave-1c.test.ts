import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { validateTestCase } from '../src/validator.js';
import { stepWording } from '../src/wording.js';
import type { Step } from '../src/types.js';

function validateStep(step: Record<string, unknown>) {
  return validateTestCase({ formatVersion: 1, name: 'Check', steps: [step] });
}

describe('wave 1C step format', () => {
  test('external API check and email check steps validate and read plainly', () => {
    const http = {
      type: 'api.httpCheck',
      url: 'https://example.com/health',
      expectedStatus: 200,
      bodyContains: 'ok',
      output: { status: 'HttpStatus' },
    };
    assert.equal(validateStep(http).valid, true);
    assert.equal(
      stepWording(http as Step),
      'Check GET https://example.com/health returns 200 and contains "ok"',
    );

    const email = {
      type: 'assert.emailReceived',
      source: 'mail/inbox',
      subjectContains: 'Welcome',
      bodyContains: '424242',
      timeoutMs: 30000,
    };
    assert.equal(validateStep(email).valid, true);
    assert.equal(
      stepWording(email as Step),
      'Check an email was received (subject contains "Welcome", body contains "424242")',
    );
  });

  test('invalid external check parameters fail with paths', () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ type: 'api.httpCheck', url: 'https://example.com', method: 'POST' }, /steps\[0\]\.method/],
      [{ type: 'api.httpCheck', url: 'https://example.com', expectedStatus: 600 }, /expectedStatus/],
      [{ type: 'api.httpCheck' }, /steps\[0\]\.url/],
      [{ type: 'assert.emailReceived', source: 'mail' }, /at least one of subjectContains/],
      [{ type: 'assert.emailReceived', subjectContains: 'x' }, /steps\[0\]\.source/],
    ];
    for (const [step, pattern] of cases) {
      const result = validateStep(step);
      assert.equal(result.valid, false, JSON.stringify(step));
      assert.ok(result.errors.some((e) => pattern.test(e)), result.errors.join('; '));
    }
  });

  test('skipOnError and captureScreenshot are typed step options', () => {
    assert.equal(
      validateStep({
        type: 'ui.click', label: 'Save', skipOnError: true, captureScreenshot: true,
      }).valid,
      true,
    );
    for (const key of ['skipOnError', 'captureScreenshot']) {
      const result = validateStep({ type: 'ui.click', label: 'Save', [key]: 'yes' });
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes(key)), result.errors.join('; '));
    }
  });

  test('database query parameters and assertions validate', () => {
    assert.equal(
      validateStep({
        type: 'data.databaseQuery',
        connection: 'data/leads.db',
        query: 'SELECT LastName FROM leads WHERE Score > ?',
        parameters: [10, 'Acme', true, null],
        assertCount: 1,
        assert: [{ field: 'LastName', equals: 'Sharma' }],
        outputVariable: 'Rows',
      }).valid,
      true,
    );
    const bad = validateStep({
      type: 'data.databaseQuery',
      connection: 'data/leads.db',
      query: 'SELECT 1',
      parameters: [{ nested: true }],
      outputVariable: 'Rows',
    });
    assert.equal(bad.valid, false);
    assert.ok(bad.errors.some((e) => /parameters/.test(e)), bad.errors.join('; '));
  });
});
