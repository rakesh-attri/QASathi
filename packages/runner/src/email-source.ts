/**
 * Email sources for assert.emailReceived steps.
 *
 * The built-in source reads email from disk: a maildir folder (with
 * cur/new/tmp subfolders), a plain folder of .eml files, a single
 * .eml file, or an .mbox file. That covers the common test setup
 * where a local mail catcher or a Salesforce email-to-case style
 * drop folder writes messages to disk. A host app that reads a real
 * mailbox (IMAP and similar) injects its own EmailSource through
 * RunOptions.emailSource instead; the step semantics stay the same.
 */

import type { EmailMessage, EmailSource } from "./types.js";

export type { EmailMessage, EmailSource };

function decodeEncodedWords(value: string): string {
  return value.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (_match, _charset: string, encoding: string, text: string) => {
      try {
        if (encoding.toLowerCase() === "b") {
          return Buffer.from(text, "base64").toString("utf8");
        }
        return Buffer.from(text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
          String.fromCharCode(parseInt(hex, 16)),
        ), "latin1").toString("utf8");
      } catch {
        return text;
      }
    },
  );
}

function decodeBody(body: string, encoding: string | undefined): string {
  const kind = (encoding ?? "").trim().toLowerCase();
  try {
    if (kind === "base64") {
      return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
    }
    if (kind === "quoted-printable") {
      const bytes = body
        .replace(/=\r?\n/g, "")
        .replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
          String.fromCharCode(parseInt(hex, 16)),
        );
      return Buffer.from(bytes, "latin1").toString("utf8");
    }
  } catch {
    return body;
  }
  return body;
}

function splitHeaders(raw: string): { headers: Map<string, string>; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  const splitAt = normalized.indexOf("\n\n");
  const head = splitAt >= 0 ? normalized.slice(0, splitAt) : normalized;
  const body = splitAt >= 0 ? normalized.slice(splitAt + 2) : "";
  const headers = new Map<string, string>();
  let current: string | undefined;
  for (const line of head.split("\n")) {
    if (/^[ \t]/.test(line) && current) {
      headers.set(current, `${headers.get(current)} ${line.trim()}`);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    current = line.slice(0, colon).trim().toLowerCase();
    headers.set(current, line.slice(colon + 1).trim());
  }
  return { headers, body };
}

function extractTextBody(headers: Map<string, string>, body: string): string {
  const contentType = headers.get("content-type") ?? "";
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  if (/multipart\//i.test(contentType) && boundary) {
    // parts[0] is the preamble before the first boundary, not a part.
    const parts = body.split(`--${boundary}`).slice(1);
    for (const part of parts) {
      if (!part.trim() || part.trim() === "--") continue;
      const { headers: partHeaders, body: partBody } = splitHeaders(part.replace(/^\n+/, ""));
      const partType = partHeaders.get("content-type") ?? "text/plain";
      if (/text\/plain/i.test(partType)) {
        return decodeBody(partBody, partHeaders.get("content-transfer-encoding")).trim();
      }
    }
    // No plain-text part: fall through and return the raw body so a
    // body-contains check can still match what is there.
  }
  return decodeBody(body, headers.get("content-transfer-encoding")).trim();
}

/** Parse one raw RFC 5322 message (.eml content) into an EmailMessage. */
export function parseEmailMessage(raw: string, source?: string): EmailMessage {
  const { headers, body } = splitHeaders(raw);
  const header = (name: string) => decodeEncodedWords(headers.get(name) ?? "");
  return {
    subject: header("subject"),
    from: header("from"),
    to: header("to"),
    date: headers.get("date"),
    body: extractTextBody(headers, body),
    source,
  };
}

/** Split an .mbox file into its messages. */
export function parseMbox(raw: string, source?: string): EmailMessage[] {
  const chunks = raw.split(/^From \S+ .*$/m).map((c) => c.trim()).filter(Boolean);
  return chunks.map((chunk) => parseEmailMessage(chunk, source));
}

export interface EmailCriteria {
  subjectContains?: string;
  fromContains?: string;
  toContains?: string;
  bodyContains?: string;
}

/** First message matching every given criterion (case-insensitive). */
export function findEmail(
  messages: EmailMessage[],
  criteria: EmailCriteria,
): EmailMessage | undefined {
  const contains = (value: string, needle?: string) =>
    needle === undefined || value.toLowerCase().includes(needle.toLowerCase());
  return messages.find(
    (message) =>
      contains(message.subject, criteria.subjectContains) &&
      contains(message.from, criteria.fromContains) &&
      contains(message.to, criteria.toContains) &&
      contains(message.body, criteria.bodyContains),
  );
}

const MESSAGE_FILE = /\.(eml|mbox)$/i;

/**
 * Email source backed by a local path: a maildir folder, a folder of
 * .eml files, a single .eml file, or an .mbox file. Listing is
 * re-read on every call so polling sees newly delivered mail.
 */
export function createFileEmailSource(path: string): EmailSource {
  return {
    async list(): Promise<EmailMessage[]> {
      const fs = await import("node:fs/promises");
      const pathModule = await import("node:path");
      let stat: Awaited<ReturnType<typeof fs.stat>>;
      try {
        stat = await fs.stat(path);
      } catch {
        throw new Error(
          `Email source "${path}" was not found. Point the step at a maildir folder, ` +
            "a folder of .eml files, or a single .eml/.mbox file, relative to the test file.",
        );
      }
      const readMessageFile = async (file: string): Promise<EmailMessage[]> => {
        const raw = await fs.readFile(file, "utf8");
        return /\.mbox$/i.test(file) ? parseMbox(raw, file) : [parseEmailMessage(raw, file)];
      };
      if (stat.isFile()) return readMessageFile(path);
      if (!stat.isDirectory()) {
        throw new Error(`Email source "${path}" is neither a file nor a folder, so no email can be read from it.`);
      }
      const entries = await fs.readdir(path, { withFileTypes: true });
      const maildirParts = entries
        .filter((entry) => entry.isDirectory() && ["cur", "new"].includes(entry.name))
        .map((entry) => pathModule.join(path, entry.name));
      const folders = maildirParts.length > 0 ? maildirParts : [path];
      const messages: EmailMessage[] = [];
      for (const folder of folders) {
        const files = (await fs.readdir(folder, { withFileTypes: true }))
          .filter(
            (entry) =>
              entry.isFile() &&
              !entry.name.startsWith(".") &&
              (MESSAGE_FILE.test(entry.name) || !entry.name.includes(".")),
          )
          .map((entry) => pathModule.join(folder, entry.name))
          .sort();
        for (const file of files) messages.push(...(await readMessageFile(file)));
      }
      return messages;
    },
  };
}
