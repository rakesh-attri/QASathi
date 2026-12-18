/**
 * Minimal pure-JavaScript .xlsx reader for data-driven tests.
 *
 * An .xlsx file is a ZIP of XML parts. This reader parses the ZIP
 * central directory, inflates entries with Node's zlib (no native or
 * third-party dependency), resolves shared strings, and returns the
 * first (or named) sheet as header-keyed row objects — the same shape
 * parseCsv returns, so CSV and Excel data drive tests identically.
 *
 * Supported: shared strings, inline strings, numbers, booleans,
 * formula cached values, sparse cells, multiple sheets (select by
 * name). Dates surface as their Excel serial number string; format
 * date cells as text in the sheet when a test needs a date string.
 */
import { inflateRawSync } from "node:zlib";

function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory record: scan backwards for its signature.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a valid .xlsx file: ZIP directory not found. Save the workbook as .xlsx and try again.");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map<string, Uint8Array>();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    // Local header: name/extra lengths may differ from the central copy.
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) entries.set(name, compressed);
    else if (method === 8) entries.set(name, inflateRawSync(compressed));
    else throw new Error(`Unsupported ZIP compression method ${method} in .xlsx file.`);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? decodeXml(m[1]) : undefined;
}

function textOf(xml: string, tag: string): string {
  // Concatenate every <tag>...</tag> (rich text runs split one string).
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  let out = "";
  for (const m of xml.matchAll(re)) out += decodeXml(m[1]);
  return out;
}

function columnIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? "";
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

export interface ExcelSheetInfo { name: string; path: string }

/** List sheet names in a workbook. */
export function listExcelSheets(bytes: Uint8Array): string[] {
  return sheetInfos(readZipEntries(bytes)).map((s) => s.name);
}

function sheetInfos(entries: Map<string, Uint8Array>): ExcelSheetInfo[] {
  const decoder = new TextDecoder();
  const workbook = entries.get("xl/workbook.xml");
  if (!workbook) throw new Error("Not a valid .xlsx file: xl/workbook.xml is missing.");
  const relsXml = entries.get("xl/_rels/workbook.xml.rels");
  const rels = new Map<string, string>();
  if (relsXml) {
    for (const m of decoder.decode(relsXml).matchAll(/<Relationship\b[^>]*>/g)) {
      const id = attr(m[0], "Id");
      const target = attr(m[0], "Target");
      if (id && target) rels.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`);
    }
  }
  const sheets: ExcelSheetInfo[] = [];
  for (const m of decoder.decode(workbook).matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name") ?? `Sheet${sheets.length + 1}`;
    const rid = attr(m[0], "r:id");
    const path = (rid && rels.get(rid)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    sheets.push({ name, path });
  }
  return sheets;
}

/**
 * Parse an .xlsx workbook into header-keyed rows of strings.
 * `sheet` selects by name; default is the first sheet.
 */
export function parseXlsx(bytes: Uint8Array, sheet?: string): Array<Record<string, string>> {
  const entries = readZipEntries(bytes);
  const decoder = new TextDecoder();
  const sheets = sheetInfos(entries);
  const chosen = sheet ? sheets.find((s) => s.name === sheet) : sheets[0];
  if (!chosen) {
    throw new Error(`Sheet "${sheet}" was not found. Sheets in this workbook: ${sheets.map((s) => s.name).join(", ") || "(none)"}.`);
  }
  const sheetXml = entries.get(chosen.path);
  if (!sheetXml) throw new Error(`Sheet "${chosen.name}" data is missing from the workbook.`);

  const shared: string[] = [];
  const sharedXml = entries.get("xl/sharedStrings.xml");
  if (sharedXml) {
    for (const m of decoder.decode(sharedXml).matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(textOf(m[1], "t"));
    }
  }

  const grid: string[][] = [];
  for (const rowMatch of decoder.decode(sheetXml).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g)) {
      const attrs = cellMatch[1] ?? cellMatch[3] ?? "";
      const inner = cellMatch[2] ?? "";
      const ref = attr(attrs, "r");
      const index = ref ? columnIndex(ref) : cells.length;
      const type = attr(attrs, "t");
      let value = "";
      if (type === "inlineStr") value = textOf(inner, "t");
      else {
        const raw = textOf(inner, "v");
        if (type === "s") value = shared[Number(raw)] ?? "";
        else if (type === "b") value = raw === "1" ? "true" : "false";
        else value = raw;
      }
      while (cells.length < index) cells.push("");
      cells[index] = value;
    }
    if (cells.some((c) => c.trim() !== "")) grid.push(cells);
  }
  if (grid.length === 0) return [];
  const headers = grid[0].map((h) => h.trim());
  return grid.slice(1).map((cells) => {
    const row: Record<string, string> = {};
    headers.forEach((h, i) => { if (h) row[h] = cells[i] ?? ""; });
    return row;
  });
}
