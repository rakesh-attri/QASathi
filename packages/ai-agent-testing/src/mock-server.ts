import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Mock Agent API server for proof and CI: a real HTTP server speaking
 * the session/message/end shapes SalesforceAgentClient expects, so a
 * conversation test exercises the actual client, headers, and JSON
 * parsing — no org or credentials needed. Replies come from the
 * caller's script; nothing is answered with invented agent content
 * beyond what the script returns.
 */

export interface MockAgentRequest {
  method: string;
  path: string;
  authorizationPresent: boolean;
  body: unknown;
}

export interface MockAgentReply {
  text: string;
  intent?: string;
}

export type MockAgentHandler = (
  message: string,
  turnIndex: number,
) => MockAgentReply | string | Promise<MockAgentReply | string>;

export interface MockAgentServer {
  /** Base URL to pass as instanceUrl to SalesforceAgentClient. */
  url: string;
  requests: MockAgentRequest[];
  close(): Promise<void>;
}

export async function startMockAgentServer(handler: MockAgentHandler): Promise<MockAgentServer> {
  const requests: MockAgentRequest[] = [];
  let turnIndex = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body: unknown;
        if (raw) { try { body = JSON.parse(raw); } catch { body = raw; } }
        requests.push({
          method: req.method ?? '',
          path: req.url ?? '',
          authorizationPresent: Boolean(req.headers.authorization),
          body,
        });
        const send = (status: number, payload: unknown): void => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(payload === undefined ? '' : JSON.stringify(payload));
        };
        const url = req.url ?? '';
        if (req.method === 'POST' && /\/sessions$/.test(url)) {
          turnIndex = 0;
          send(200, { sessionId: 'mock-session-1' });
        } else if (req.method === 'POST' && /\/messages$/.test(url)) {
          const message = (body as { message?: { text?: string } } | undefined)?.message?.text ?? '';
          try {
            const reply = await handler(message, turnIndex);
            turnIndex += 1;
            const normalized: MockAgentReply = typeof reply === 'string' ? { text: reply } : reply;
            send(200, {
              messages: [{
                type: 'Text',
                message: normalized.text,
                ...(normalized.intent ? { intent: normalized.intent } : {}),
              }],
            });
          } catch (error) {
            send(500, { message: error instanceof Error ? error.message : String(error) });
          }
        } else if (req.method === 'DELETE' && /\/sessions\/[^/]+$/.test(url)) {
          send(204, undefined);
        } else {
          send(404, { message: `Mock Agent API has no route for ${req.method} ${url}` });
        }
      })();
    });
  });
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolvePromise, reject) =>
      server.close((error) => (error ? reject(error) : resolvePromise()))),
  };
}
