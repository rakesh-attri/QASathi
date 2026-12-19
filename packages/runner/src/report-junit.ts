import type { RunReport } from "./types.js";

/**
 * JUnit XML report for CI systems (GitHub Actions test reporters,
 * Jenkins JUnit plugin, GitLab test reports, Azure DevOps publish
 * test results). One <testsuite> per test case run, one <testcase>
 * per step, so failures point at the exact step that broke.
 */

export interface JUnitReportOptions {
  /** Name for the outer <testsuites> element. */
  suiteName?: string;
  /**
   * Test names that passed only after a retry. They are marked with a
   * flaky property and a <system-out> note so CI can surface them
   * without failing the build.
   */
  flakyTestNames?: ReadonlySet<string> | string[];
  /** Attempt counts by test name, recorded as a property when > 1. */
  attemptsByTestName?: Record<string, number>;
}

function xmlEscape(value: string): string {
  return value
    // Strip characters XML 1.0 cannot represent (keeps tab/newline/CR).
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function seconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(3);
}

export function reportToJUnitXml(
  reports: RunReport | RunReport[],
  options: JUnitReportOptions = {},
): string {
  const list = Array.isArray(reports) ? reports : [reports];
  const flaky = new Set(options.flakyTestNames ?? []);
  const totalTests = list.reduce((n, r) => n + r.summary.total, 0);
  const totalFailures = list.reduce((n, r) => n + r.summary.failed, 0);
  const totalSkipped = list.reduce((n, r) => n + r.summary.skipped, 0);
  const totalMs = list.reduce((n, r) => n + r.durationMs, 0);

  const suites = list.map((report) => {
    const isFlaky = flaky.has(report.testName);
    const attempts = options.attemptsByTestName?.[report.testName];
    const properties: string[] = [];
    if (isFlaky) properties.push(`<property name="flaky" value="true"/>`);
    if (attempts !== undefined && attempts > 1) {
      properties.push(`<property name="attempts" value="${attempts}"/>`);
    }
    const cases = report.results.map((result) => {
      const name = xmlEscape(`${result.path} ${result.label}`);
      const head =
        `    <testcase classname="${xmlEscape(report.testName)}" name="${name}" ` +
        `time="${seconds(result.durationMs)}"`;
      if (result.status === "passed") return `${head}/>`;
      if (result.status === "skipped") {
        return `${head}>\n      <skipped/>\n    </testcase>`;
      }
      const message = result.explanation ?? result.error ?? "Step failed.";
      const detail = [result.error, result.explanation]
        .filter((v, i, a) => v && a.indexOf(v) === i)
        .join("\n");
      const screenshot = result.screenshot
        ? `\nScreenshot: ${result.screenshot}`
        : "";
      return (
        `${head}>\n      <failure message="${xmlEscape(message)}" type="${xmlEscape(result.type)}">` +
        `${xmlEscape(detail || message)}${xmlEscape(screenshot)}</failure>\n    </testcase>`
      );
    });
    const lines = [
      `  <testsuite name="${xmlEscape(report.testName)}" tests="${report.summary.total}" ` +
        `failures="${report.summary.failed}" errors="0" skipped="${report.summary.skipped}" ` +
        `time="${seconds(report.durationMs)}" timestamp="${xmlEscape(report.startedAt)}">`,
    ];
    if (properties.length > 0) {
      lines.push("    <properties>", ...properties.map((p) => `      ${p}`), "    </properties>");
    }
    lines.push(...cases);
    if (isFlaky) {
      lines.push(
        `    <system-out>${xmlEscape(
          `Flaky: "${report.testName}" passed after ${attempts ?? "multiple"} attempts. ` +
            "It is marked flaky rather than failed; investigate the earlier failure.",
        )}</system-out>`,
      );
    }
    lines.push("  </testsuite>");
    return lines.join("\n");
  });

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<testsuites name="${xmlEscape(options.suiteName ?? "OrgSaathi")}" tests="${totalTests}" ` +
      `failures="${totalFailures}" errors="0" skipped="${totalSkipped}" time="${seconds(totalMs)}">`,
    ...suites,
    `</testsuites>`,
    "",
  ].join("\n");
}
