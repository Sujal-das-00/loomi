import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, InvalidArgumentError } from 'commander';
import open from 'open';
import { analyze, type Analysis } from '@loomi/analyzer';
import { createServer, expandPath, listen } from './server.js';

declare const __VERSION__: string;

interface Flags {
  port: number;
  open: boolean;
  json?: string;
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new InvalidArgumentError('Use a number from 0 to 65535.');
  return port;
}

function fail(message: string): never {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

function summary({ graph }: Analysis): string {
  const { stats } = graph;
  const n = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
  const risks = stats.risks.N_PLUS_ONE_LOOP + stats.risks.DEAD_FUNCTION + stats.risks.UNHANDLED_ASYNC;
  return [
    `  ${n(stats.files, 'file')}, ${stats.pages ? `${n(stats.pages, 'page')}, ` : ''}${stats.components ? `${n(stats.components, 'component')}, ` : ''}${stats.endpoints || !stats.pages ? `${n(stats.endpoints, 'endpoint')}, ` : ''}${n(stats.functions, 'function')}, ${n(stats.loops, 'loop')}, ${n(risks, 'warning')}  (${(stats.durationMs / 1000).toFixed(1)}s)`,
    ...graph.notices.map((notice) => `  Note: ${notice}`),
  ].join('\n');
}

async function run(folder: string, flags: Flags) {
  const root = expandPath(folder);
  if (!fs.existsSync(root)) fail(`Folder not found: ${root}`);
  if (!fs.statSync(root).isDirectory()) fail(`That is a file, not a folder: ${root}`);

  console.log(`\n  Loomi\n  Mapping ${root}`);
  const analysis = analyze(root);
  console.log(summary(analysis));

  if (flags.json) {
    const out = path.resolve(flags.json);
    fs.writeFileSync(out, JSON.stringify(analysis.graph, null, 2));
    console.log(`\n  Graph written to ${out}\n`);
    return;
  }

  const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui');
  if (!fs.existsSync(path.join(uiDir, 'index.html'))) fail('The web UI is missing from this build. Run `npm run build`.');
  const app = createServer({ uiDir, initial: analysis });
  const port = await listen(app, flags.port);
  const url = `http://localhost:${port}`;
  if (flags.port && port !== flags.port) console.log(`  Port ${flags.port} is in use, so this is on ${port}.`);
  console.log(`\n  Open: ${url}\n  Your code stays on this machine. Press Ctrl+C to stop.\n`);
  if (flags.open) {
    const child = await open(url).catch(() => null);
    child?.on('error', () => {}); // No browser available: the URL above is enough.
  }
  const stop = () => void app.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

new Command()
  .name('loomi')
  .description('Map a JS/TS codebase and explore it in a local web UI.')
  .version(__VERSION__)
  .argument('[path]', 'folder to map', '.')
  .option('-p, --port <number>', 'port for the local UI', parsePort, 26862)
  .option('--no-open', 'do not open the browser')
  .option('--json <outFile>', 'write the graph as JSON and exit')
  .action((folder: string, flags: Flags) => run(folder, flags).catch((error: Error) => fail(error.message)))
  .parse();
