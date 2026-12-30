import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { fileInside, openInVsCode } from './editor.js';
import { analyze, gitInfo, review, type Analysis } from '@loomi/analyzer';

export const HOST = '127.0.0.1';
const LOCAL_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

export interface ServerOptions {
  uiDir: string;
  initial: Analysis;
}

const isLocal = (host: string | undefined) => !!host && LOCAL_NAMES.has(host.replace(/:\d+$/, ''));

/** `~/code` and quoted paths pasted from a terminal both work. */
export function expandPath(input: string): string {
  const text = input.trim().replace(/^(['"])(.*)\1$/, '$2');
  return path.resolve(text === '~' || text.startsWith('~/') ? path.join(os.homedir(), text.slice(1)) : text);
}

function folderProblem(folder: string): string | null {
  try {
    return fs.statSync(folder).isDirectory() ? null : `That is a file, not a folder: ${folder}`;
  } catch {
    return `Folder not found: ${folder}`;
  }
}

export function createServer({ uiDir, initial }: ServerOptions): FastifyInstance {
  let current = initial;
  const app = Fastify({ logger: false });

  // Only this machine's browser, on this page, may talk to the server. The Host check
  // stops DNS rebinding and the Origin check stops other sites from posting scans.
  app.addHook('onRequest', async (req, reply) => {
    const { host, origin } = req.headers;
    if (!isLocal(host) || (origin && origin !== `http://${host}`)) {
      return reply.code(403).send({ error: 'This server only answers requests from its own page.' });
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });

  app.get('/api/graph', async () => current.graph);

  app.post<{ Body: { path?: string } | null }>('/api/scan', async (req, reply) => {
    const wanted = req.body?.path;
    const folder = wanted ? expandPath(String(wanted)) : current.graph.root;
    const problem = folderProblem(folder);
    if (problem) return reply.code(400).send({ error: problem });
    try {
      current = analyze(folder);
      return current.graph;
    } catch (error) {
      return reply.code(500).send({ error: `Could not map this folder: ${(error as Error).message}` });
    }
  });

  /** Branches and commits the current code can be compared with. */
  app.get('/api/git', async () => gitInfo(current.graph.root));

  // Reads the folder again first, so the graph and the changed lines describe the same code.
  app.post<{ Body: { base?: string } | null }>('/api/review', async (req, reply) => {
    try {
      current = analyze(current.graph.root);
      return { graph: current.graph, review: review(current, String(req.body?.base || 'HEAD')) };
    } catch (error) {
      return reply.code(400).send({ error: (error as Error).message });
    }
  });

  app.get<{ Querystring: { id?: string } }>('/api/flow', async (req, reply) => {
    const flow = current.flow(req.query.id ?? '');
    return flow ?? reply.code(404).send({ error: 'No control flow for this item.' });
  });

  app.get<{ Querystring: { file?: string } }>('/api/source', async (req, reply) => {
    // Looks the path up among scanned files, so it cannot reach anything else on disk.
    const text = current.source(req.query.file ?? '');
    return text === null ? reply.code(404).send({ error: 'That file is not part of this scan.' }) : { text };
  });

  /** Any file of the folder, since a review also lists files that are not mapped. */
  app.post<{ Body: { file?: unknown; line?: unknown } | null }>('/api/open', async (req, reply) => {
    const { root } = current.graph;
    const { file, line } = req.body ?? {};
    const full = typeof file === 'string' ? fileInside(root, file) : null;
    if (!full) return reply.code(404).send({ error: 'That file is not in this folder any more. Re-scan to update the map.' });
    if (!Number.isInteger(line) || (line as number) < 1) return reply.code(400).send({ error: 'That is not a line number.' });
    try {
      await openInVsCode(root, full, line as number);
      return { ok: true };
    } catch (error) {
      return reply.code(500).send({ error: (error as Error).message });
    }
  });

  /** Folder names for the Open folder dialog. */
  app.get<{ Querystring: { path?: string } }>('/api/browse', async (req, reply) => {
    const folder = expandPath(req.query.path || path.dirname(current.graph.root));
    const problem = folderProblem(folder);
    if (problem) return reply.code(400).send({ error: problem });
    try {
      const folders = fs
        .readdirSync(folder, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
        .map((e) => ({ name: e.name, isProject: fs.existsSync(path.join(folder, e.name, 'package.json')) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const parent = path.dirname(folder);
      return { path: folder, parent: parent === folder ? null : parent, home: os.homedir(), folders };
    } catch {
      return reply.code(403).send({ error: `No permission to read ${folder}` });
    }
  });

  app.register(fastifyStatic, { root: uiDir });
  return app;
}

/** Tries the wanted port, then the next few when it is taken. */
export async function listen(app: FastifyInstance, port: number): Promise<number> {
  for (let p = port; ; p++) {
    try {
      await app.listen({ port: p, host: HOST });
      const address = app.server.address();
      return typeof address === 'object' && address ? address.port : p;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || port === 0 || p >= port + 10) throw error;
    }
  }
}
