#!/usr/bin/env node
/**
 * OrgSaathi MCP server entry point.
 *
 *   orgsaathi-mcp --project <dir>
 *
 * Project directory defaults to ORGSAATHI_PROJECT_DIR, then the
 * current working directory. Speaks MCP over stdio; see README.md
 * for client configuration examples.
 */
import { serveStdio } from './server.js';

function projectDirFromArgs(argv: string[]): string {
  const flagIndex = argv.indexOf('--project');
  if (flagIndex >= 0) {
    const value = argv[flagIndex + 1];
    if (!value) {
      process.stderr.write('orgsaathi-mcp: --project needs a directory argument.\n');
      process.exit(2);
    }
    return value;
  }
  return process.env.ORGSAATHI_PROJECT_DIR ?? process.cwd();
}

const projectDir = projectDirFromArgs(process.argv.slice(2));
process.stderr.write(`orgsaathi-mcp: serving project ${projectDir} over stdio\n`);
await serveStdio({ projectDir });
