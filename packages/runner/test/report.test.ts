import { test } from "node:test";
import assert from "node:assert/strict";
import { reportToHtmlWithVideo, type RunReport } from "../src/index.js";

const report: RunReport = {
  testName: "Create and Convert Lead",
  status: "passed",
  startedAt: "2026-12-18T12:00:00.000Z",
  finishedAt: "2026-12-18T12:00:10.000Z",
  durationMs: 10000,
  results: [
    {
      stepId: "s1",
      path: "1",
      type: "salesforce.connect",
      label: "Connect to Salesforce",
      status: "passed",
      durationMs: 100,
    },
  ],
  summary: { total: 1, passed: 1, failed: 0, skipped: 0 },
  variables: {},
};

test("HTML report embeds the run video when videoPath is given", () => {
  const html = reportToHtmlWithVideo(report, { videoPath: "videos/run.webm" });
  assert.match(html, /Run video/);
  assert.match(html, /<video[^>]+src="videos\/run\.webm"/);
  assert.match(html, /href="videos\/run\.webm"/);
  assert.match(html, /Download the run video/);
});

test("HTML report without videoPath has no video section and escapes paths", () => {
  assert.doesNotMatch(reportToHtmlWithVideo(report), /<video/);
  const html = reportToHtmlWithVideo([report], { videoPath: 'a"b<c>.webm' });
  assert.match(html, /a&quot;b&lt;c&gt;\.webm/);
  assert.doesNotMatch(html, /src="a"b/);
});
