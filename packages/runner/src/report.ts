import { reportToHtml } from "./engine.js";
import type { RunReport } from "./types.js";

export interface ReportHtmlOptions {
  /**
   * Path (or URL) of the recorded run video. When set, the report
   * embeds a video player and a download link. The path is written
   * as given, so callers should pass a path relative to the report
   * file when the two will be moved together.
   */
  videoPath?: string;
}

function htmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * HTML run report with an optional recorded-video section.
 * Kept separate from engine.ts so report rendering can grow without
 * touching the execution engine.
 */
export function reportToHtmlWithVideo(
  reports: RunReport | RunReport[],
  options: ReportHtmlOptions = {},
): string {
  const html = reportToHtml(reports);
  if (!options.videoPath) return html;
  const src = htmlEscape(options.videoPath);
  const section =
    `<section><h2>Run video</h2>` +
    `<p><video controls preload="metadata" style="max-width:100%" src="${src}"></video></p>` +
    `<p><a href="${src}">Download the run video</a></p></section>`;
  return html.includes("</body>")
    ? html.replace("</body>", `${section}</body>`)
    : html + section;
}
