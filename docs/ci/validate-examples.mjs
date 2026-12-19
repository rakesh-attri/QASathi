#!/usr/bin/env node
/**
 * Validate the CI examples in this folder locally:
 *
 *   node docs/ci/validate-examples.mjs
 *
 * What this proves:
 *   - The three YAML examples parse as YAML (js-yaml when available,
 *     otherwise Python/PyYAML when available; the parser used is
 *     printed, and parsing is reported as skipped when neither is).
 *   - Each example has the structural pieces its CI system needs
 *     (jobs/steps, stages, JUnit publishing, cleanup-on-failure).
 *     The Jenkinsfile gets structural checks only — there is no
 *     Groovy/Jenkins runtime here, so it is NOT compiled or linted
 *     by Jenkins itself.
 *   - Every OrgSaathi CLI command in every example uses a real
 *     subcommand and known flags.
 *   - Each example's command form runs locally in dry-run mode
 *     (data generate / run / data cleanup with --dry-run), when the
 *     CLI is built (apps/cli/dist). No Salesforce org is touched.
 *
 * What this does NOT prove: that GitHub/GitLab/Jenkins/Azure accept
 * and execute these files. That needs a real run on each system.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ciDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(ciDir, '..', '..');

const EXAMPLES = [
  {
    name: 'GitHub Actions',
    file: 'github-actions.yml',
    yaml: true,
    required: ['jobs:', 'runs-on:', 'steps:', 'ORGSAATHI_JWT_PRIVATE_KEY', 'if: always()'],
  },
  {
    name: 'GitLab CI',
    file: path.join('gitlab', '.gitlab-ci.yml'),
    yaml: true,
    required: ['stages:', 'script:', 'after_script:', 'artifacts:', 'junit:'],
  },
  {
    name: 'Azure DevOps',
    file: path.join('azure', 'azure-pipelines.yml'),
    yaml: true,
    required: ['steps:', 'PublishTestResults@2', 'condition: always()'],
  },
  {
    name: 'Jenkins',
    file: path.join('jenkins', 'Jenkinsfile'),
    yaml: false,
    required: ['pipeline {', 'agent', 'stages {', 'post {', 'junit ', 'credentials('],
  },
];

const KNOWN_SUBCOMMANDS = ['run', 'validate', 'data generate', 'data cleanup', 'cycle due', 'cycle run', 'dashboard export'];
const KNOWN_FLAGS = new Set([
  '--auth', '--junit', '--report', '--screenshots', '--video', '--object',
  '--count', '--tag', '--seed', '--dry-run', '--data', '--data-table',
  '--data-query', '--url', '--state', '--cycle', '--project', '--out',
]);

let failures = 0;
const report = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

/* ---------------- YAML parsing ---------------- */

async function yamlParser() {
  try {
    const yaml = await import('js-yaml');
    return { name: 'js-yaml', parse: (text) => yaml.load(text) };
  } catch { /* fall through */ }
  const probe = spawnSync('python3', ['-c', 'import yaml'], { encoding: 'utf8' });
  if (probe.status === 0) {
    return {
      name: 'python3/PyYAML',
      parse: (text, file) => {
        const result = spawnSync(
          'python3',
          ['-c', 'import sys, yaml, json; json.dump(yaml.safe_load(open(sys.argv[1])), sys.stdout, default=str)', file],
          { encoding: 'utf8' },
        );
        if (result.status !== 0) throw new Error(result.stderr.trim().split('\n').at(-1));
        return JSON.parse(result.stdout);
      },
    };
  }
  return null;
}

/* ---------------- command extraction ---------------- */

function extractCommands(text) {
  const joined = text.replace(/\\\n\s*/g, ' ');
  const commands = [];
  for (const line of joined.split('\n')) {
    const match = /\$ORGSAATHI_CLI\s+(.+?)\s*$/.exec(line.trim());
    if (match) commands.push(match[1].replace(/\s*\|\|\s*(status=1|true)\s*$/, '').trim());
  }
  return commands;
}

function checkCommand(command) {
  const tokens = command.split(/\s+/);
  const subcommand = KNOWN_SUBCOMMANDS.find(
    (known) => command === known || command.startsWith(`${known} `),
  );
  if (!subcommand) return `unknown subcommand in "${command}"`;
  for (const token of tokens) {
    if (token.startsWith('--') && !KNOWN_FLAGS.has(token.split('=')[0])) {
      return `unknown flag ${token} in "${command}"`;
    }
  }
  return null;
}

/* ---------------- main ---------------- */

const parser = await yamlParser();
console.log(`YAML parser: ${parser ? parser.name : 'none available (parse checks skipped)'}\n`);

const cliDist = path.join(repoRoot, 'apps', 'cli', 'dist', 'src', 'cli.js');
const exampleTest = path.join(repoRoot, 'examples', 'account-crud', 'account-crud.testcase.json');

for (const example of EXAMPLES) {
  const file = path.join(ciDir, example.file);
  const text = readFileSync(file, 'utf8');
  console.log(`== ${example.name} (${example.file})`);

  if (example.yaml) {
    if (parser) {
      try {
        const parsed = parser.parse(text, file);
        report(parsed && typeof parsed === 'object', 'YAML parses');
      } catch (error) {
        report(false, 'YAML parses', error.message);
      }
    } else {
      console.log('SKIP  YAML parses — no YAML parser available locally');
    }
  } else {
    const opens = (text.match(/{/g) ?? []).length;
    const closes = (text.match(/}/g) ?? []).length;
    report(opens === closes, 'Jenkinsfile braces balance (structural only, not compiled)', `${opens} open / ${closes} close`);
  }

  for (const needle of example.required) {
    report(text.includes(needle), `contains ${JSON.stringify(needle)}`);
  }

  const commands = extractCommands(text);
  report(commands.length >= 3, 'OrgSaathi commands found', `${commands.length} command(s)`);
  for (const command of commands) {
    const problem = checkCommand(command);
    report(!problem, `command form: ${command}`, problem ?? '');
  }

  // Dry-run this example's command forms locally: same subcommands and
  // flags, with --dry-run and a local example test file. The --auth
  // flag is dropped because dry runs need no org connection.
  if (!existsSync(cliDist)) {
    console.log('SKIP  CLI dry-runs — CLI not built (npm run build --workspace=@orgsaathi/cli)');
    continue;
  }
  const dryRuns = [
    ['data', 'generate', '--object', 'Lead', '--count', '25', '--tag', 'ci-validate', '--seed', '42', '--dry-run'],
    ['run', exampleTest, '--dry-run'],
    ['data', 'cleanup', '--tag', 'ci-validate', '--dry-run'],
  ];
  for (const args of dryRuns) {
    try {
      execFileSync(process.execPath, [cliDist, ...args], { cwd: repoRoot, encoding: 'utf8', timeout: 60_000 });
      report(true, `CLI dry-run: orgsaathi ${args.slice(0, 2).join(' ')} ... --dry-run`);
    } catch (error) {
      report(false, `CLI dry-run: orgsaathi ${args.join(' ')}`, String(error.stdout ?? error.message).slice(0, 200));
    }
  }
  console.log('');
}

console.log(
  failures === 0
    ? 'All local checks passed. Note: these examples have not been executed on real GitHub/GitLab/Jenkins/Azure runners; first real run on each system is the remaining proof.'
    : `${failures} check(s) failed.`,
);
process.exit(failures === 0 ? 0 : 1);
