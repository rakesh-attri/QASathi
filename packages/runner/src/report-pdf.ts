/**
 * PDF run report export, written from scratch with no dependencies.
 *
 * Produces a simple, well-formed PDF (catalog, pages, Helvetica
 * fonts, content streams, and a correct cross-reference table) with
 * a summary per run and a step table: path, status, duration, and
 * what happened, including the failure explanation and screenshot
 * reference when present. Text outside Latin-1 is replaced with "?"
 * because the built-in Helvetica font cannot represent it; use the
 * HTML report when exact Unicode rendering matters.
 */

import type { RunReport } from "./types.js";

export interface PdfReportOptions {
  /** Document title. Defaults to "OrgSaathi run report". */
  title?: string;
}

const PAGE_WIDTH = 595; // A4 points
const PAGE_HEIGHT = 842;
const MARGIN = 48;
const CONTENT_RIGHT = PAGE_WIDTH - MARGIN;

interface Line {
  text: string;
  size: number;
  bold?: boolean;
  color?: [number, number, number];
  x?: number;
  spaceBefore?: number;
}

const INK: [number, number, number] = [0.08, 0.13, 0.12];
const TEAL: [number, number, number] = [0.06, 0.46, 0.43];
const GREEN: [number, number, number] = [0.02, 0.46, 0.28];
const RED: [number, number, number] = [0.71, 0.14, 0.09];
const GREY: [number, number, number] = [0.32, 0.39, 0.37];

function sanitize(text: string): string {
  return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
}

/** Approximate Helvetica character width; good enough for wrapping. */
function textWidth(text: string, size: number): number {
  let width = 0;
  for (const ch of text) {
    if ("ilj.,:;'|! ".includes(ch)) width += 0.28;
    else if ("mwMW".includes(ch)) width += 0.85;
    else if (ch >= "A" && ch <= "Z") width += 0.67;
    else width += 0.52;
  }
  return width * size;
}

function wrap(text: string, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of sanitize(text).split("\n")) {
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = current ? `${current} ${word}` : word;
      if (textWidth(candidate, size) <= maxWidth || !current) {
        if (textWidth(candidate, size) > maxWidth && !current) {
          // Single over-long word: hard-split it.
          let rest = word;
          while (textWidth(rest, size) > maxWidth && rest.length > 1) {
            let cut = rest.length;
            while (cut > 1 && textWidth(rest.slice(0, cut), size) > maxWidth) cut--;
            lines.push(rest.slice(0, cut));
            rest = rest.slice(cut);
          }
          current = rest;
        } else {
          current = candidate;
        }
      } else {
        lines.push(current);
        current = word;
      }
    }
    lines.push(current);
  }
  return lines.length ? lines : [""];
}

function reportLines(reports: RunReport[], title: string): Line[][] {
  // Returns pages of lines; table rows stay together where possible.
  const pages: Line[][] = [[]];
  let y = PAGE_HEIGHT - MARGIN;
  const push = (line: Line) => {
    const height = line.size * 1.4 + (line.spaceBefore ?? 0);
    if (y - height < MARGIN) {
      pages.push([]);
      y = PAGE_HEIGHT - MARGIN;
    }
    y -= height;
    pages[pages.length - 1].push({ ...line, x: line.x ?? MARGIN });
    // Store the baseline on the line via a side channel property.
    (pages[pages.length - 1][pages[pages.length - 1].length - 1] as Line & { y: number }).y = y;
  };
  const wrapped = (text: string, size: number, extra: Partial<Line> = {}) => {
    const x = extra.x ?? MARGIN;
    for (const part of wrap(text, size, CONTENT_RIGHT - x)) {
      push({ text: part, size, ...extra, x });
    }
  };

  wrapped(title, 18, { bold: true, color: TEAL });
  if (reports.length === 0) {
    wrapped("No runs to report. Run a test first, then export the report again.", 11, {
      spaceBefore: 10,
    });
    return pages;
  }

  reports.forEach((report, index) => {
    const heading =
      reports.length > 1 ? `${report.testName} - run ${index + 1}` : report.testName;
    wrapped(heading, 14, { bold: true, spaceBefore: 16 });
    const statusColor = report.status === "passed" ? GREEN : RED;
    wrapped(
      `Status: ${report.status}${report.aborted ? " (stopped before finishing)" : ""}` +
        `   ${report.summary.passed} passed, ${report.summary.failed} failed, ` +
        `${report.summary.skipped} skipped of ${report.summary.total} steps`,
      11,
      { color: statusColor, spaceBefore: 4 },
    );
    wrapped(
      [
        report.connection ? `Connection: ${report.connection}` : "",
        report.mode ? `Mode: ${report.mode}` : "",
        `Started: ${report.startedAt}`,
        `Duration: ${report.durationMs} ms`,
      ]
        .filter(Boolean)
        .join("   "),
      10,
      { color: GREY },
    );

    // Step table header, repeated when the table crosses a page.
    const columns = { path: MARGIN, status: MARGIN + 52, time: MARGIN + 118, label: MARGIN + 172 };
    const pushTableHeader = () => {
      push({ text: "Step", size: 10, bold: true, x: columns.path, spaceBefore: 10 });
      const headerY = (pages[pages.length - 1][pages[pages.length - 1].length - 1] as Line & { y: number }).y;
      const headerCell = (text: string, x: number) => {
        const line: Line & { y: number } = { text, size: 10, bold: true, x, y: headerY };
        pages[pages.length - 1].push(line);
      };
      headerCell("Status", columns.status);
      headerCell("Time", columns.time);
      headerCell("What happened", columns.label);
    };
    pushTableHeader();

    for (const result of report.results) {
      const labelLines = wrap(result.label, 10, CONTENT_RIGHT - columns.label);
      const detail = result.explanation ?? result.error;
      const detailLines =
        result.status === "failed" && detail
          ? wrap(detail, 9, CONTENT_RIGHT - columns.label)
          : [];
      const shotLines = result.screenshot
        ? wrap(`Screenshot: ${result.screenshot}`, 9, CONTENT_RIGHT - columns.label)
        : result.screenshotError
          ? wrap(result.screenshotError, 9, CONTENT_RIGHT - columns.label)
          : [];
      // Keep the row on one page when it fits on a fresh page.
      const rowHeight = (labelLines.length + detailLines.length + shotLines.length) * 14 + 4;
      if (y - rowHeight < MARGIN && rowHeight < PAGE_HEIGHT - 2 * MARGIN) {
        pages.push([]);
        y = PAGE_HEIGHT - MARGIN;
        pushTableHeader();
      }
      const rowTop = y;
      labelLines.forEach((text, i) => {
        if (i === 0) {
          push({ text: result.path, size: 10, x: columns.path, spaceBefore: 4 });
          const rowY = (pages[pages.length - 1][pages[pages.length - 1].length - 1] as Line & { y: number }).y;
          const cell = (cellText: string, x: number, color?: [number, number, number]) => {
            const line: Line & { y: number } = { text: cellText, size: 10, x, y: rowY, color };
            pages[pages.length - 1].push(line);
          };
          cell(
            result.status,
            columns.status,
            result.status === "passed" ? GREEN : result.status === "failed" ? RED : GREY,
          );
          cell(`${result.durationMs} ms`, columns.time, GREY);
          const labelLine: Line & { y: number } = { text, size: 10, x: columns.label, y: rowY };
          pages[pages.length - 1].push(labelLine);
        } else {
          push({ text, size: 10, x: columns.label });
        }
      });
      for (const text of detailLines) push({ text, size: 9, x: columns.label, color: RED });
      for (const text of shotLines) push({ text, size: 9, x: columns.label, color: GREY });
      void rowTop;
    }
  });
  return pages;
}

function escapePdfText(text: string): string {
  return sanitize(text)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    .replace(/[\xA0-\xFF]/g, (ch) => `\\${ch.charCodeAt(0).toString(8).padStart(3, "0")}`);
}

function pageContent(lines: Line[]): string {
  const ops: string[] = [];
  for (const line of lines as Array<Line & { y: number }>) {
    const [r, g, b] = line.color ?? INK;
    ops.push(
      `BT /${line.bold ? "F2" : "F1"} ${line.size} Tf ${r} ${g} ${b} rg ` +
        `${line.x ?? MARGIN} ${line.y.toFixed(1)} Td (${escapePdfText(line.text)}) Tj ET`,
    );
  }
  return ops.join("\n");
}

/** Render one or more run reports as a PDF document. */
export function reportToPdf(
  reports: RunReport | RunReport[],
  options: PdfReportOptions = {},
): Uint8Array {
  const list = Array.isArray(reports) ? reports : [reports];
  const title = options.title ?? "OrgSaathi run report";
  const pages = reportLines(list, title);

  // Object layout: 1 catalog, 2 pages, 3 regular font, 4 bold font,
  // then a page object and a content object per page.
  const objects: string[] = [];
  const pageObjectIds = pages.map((_, i) => 5 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] =
    `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] ` +
    `/Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  pages.forEach((lines, i) => {
    const pageId = pageObjectIds[i];
    const contentId = pageId + 1;
    const content = pageContent(lines);
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  const objectCount = 4 + pages.length * 2;
  for (let id = 1; id <= objectCount; id++) {
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefAt = pdf.length;
  pdf += `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= objectCount; id++) {
    pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  pdf +=
    `trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, "latin1"));
}
