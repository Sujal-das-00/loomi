import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyze, gitInfo, review } from '../src/index.js';

const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-test-')));
const root = path.join(repo, 'api'); // The mapped folder is only part of the repository.
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, encoding: 'utf8' });
const write = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  fs.writeFileSync(path.join(repo, name), text);
};
const commit = (message: string) => {
  git('add', '-A');
  git('commit', '-qm', message);
};
const names = (list: { label: string; change: string }[], change: string) => list.filter((x) => x.change === change).map((x) => x.label).sort();

const APP = `import express from 'express';
import { requireRole } from './auth';
import { listUsers } from './users';
const app = express();
app.get('/users', requireRole('admin'), listUsers);
app.get('/old', listUsers);
app.use(function onError(err: any, req: any, res: any, next: any) {
  res.status(500).end();
});
app.listen(1);
`;
const USERS = `import { db } from './db';
export async function listUsers(req: any, res: any) {
  res.json(await load());
}
async function load() {
  return db.query('select * from users');
}
`;

beforeAll(() => {
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'legacy.ts\n');
  write('other/ignored.ts', 'export const outside = 1;\n');
  write('api/package.json', '{"name":"api"}');
  write('api/src/app.ts', APP);
  write('api/src/users.ts', USERS);
  write('api/src/db.ts', "import { Pool } from 'pg';\nexport const db = new Pool();\n");
  write('api/src/auth.ts', 'export function requireRole(role: string) {\n  return (req: any, res: any, next: any) => next();\n}\n');
  write('api/src/moved.ts', 'export function stays() {\n  return 1;\n}\nexport function alsoStays() {\n  return 2;\n}\nstays();\nalsoStays();\n');
  write('api/src/gone.ts', 'export function removedLater() {\n  return 1;\n}\nremovedLater();\n');
  write('api/src/legacy.ts', 'export function tracked() {\n  return 1;\n}\ntracked();\n');
  commit('first');
  git('add', '-f', 'api/src/legacy.ts');
  git('commit', '-qm', 'tracked although ignored');
});
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('reviewing changes', () => {
  it('finds nothing when nothing changed, even with tracked files that are ignored', () => {
    const r = review(analyze(root), 'HEAD');
    expect({ files: r.files, functions: r.functions, endpoints: r.endpoints, risks: r.risks }).toEqual({ files: [], functions: [], endpoints: [], risks: [] });
  });

  it('links an error handler to every endpoint it covers', () => {
    const { nodes } = analyze(root).graph;
    const handler = nodes.find((n) => n.label === 'middleware /')!;
    expect(nodes.filter((n) => n.type === 'endpoint').map((n) => n.metadata.errorHandlers)).toEqual([[handler.id], [handler.id]]);
  });

  it('tells real changes from lines that only moved', () => {
    git('mv', 'api/src/moved.ts', 'api/src/renamed.ts');
    fs.rmSync(path.join(repo, 'api/src/gone.ts'));
    write('other/ignored.ts', 'export const outside = 2;\n');
    write('api/src/users.ts', USERS.replace('\nexport async', '\n// A comment that\n// shifts every line.\nexport async').replace("return db.query('select * from users');", "for (const id of [1, 2]) await db.query('select * from users where id = $1', [id]);"));
    write('api/src/app.ts', APP.replace("requireRole('admin')", "requireRole('guest')").replace("app.get('/old', listUsers);\n", "app.get('/new', listUsers);\n"));
    write('api/src/extra file.ts', 'export function untracked() {\n  return 1;\n}\nuntracked();\n');
    write('api/logo.bin', '\0\0');

    const index = fs.readFileSync(path.join(repo, '.git/index'));
    const status = git('--no-optional-locks', 'status', '--porcelain');
    const r = review(analyze(root), 'HEAD');

    expect(r.files.map((f) => `${f.status} ${f.path}`)).toEqual([
      'added logo.bin', 'modified src/app.ts', 'added src/extra file.ts', 'deleted src/gone.ts', 'renamed src/renamed.ts', 'modified src/users.ts',
    ]);
    expect(names(r.functions, 'changed')).toEqual(['load']);
    expect(names(r.functions, 'added')).toEqual(['untracked']);
    expect(names(r.functions, 'removed')).toEqual(['removedLater']);
    expect(r.files.filter((f) => f.topLevel).map((f) => f.path)).toContain('src/app.ts');
    expect(names(r.endpoints, 'added')).toEqual(['GET /new']);
    expect(names(r.endpoints, 'removed')).toEqual(['GET /old']);
    expect(r.endpoints.find((e) => e.change === 'rewired')).toMatchObject({ label: 'GET /users', gained: ["requireRole('guest')"], lost: ["requireRole('admin')"] });
    expect(r.risks.map((x) => `${x.change} ${x.risk.code} ${x.label}`)).toEqual(['new N_PLUS_ONE_LOOP load']);
    const users = r.files.find((f) => f.path === 'src/users.ts')!;
    expect(users.hunks.flatMap((h) => h.lines).find((l) => l.text.includes('for (const id'))).toMatchObject({ kind: 'add', new: 8 });

    // Reviewing must leave the repository exactly as it was.
    expect(fs.readFileSync(path.join(repo, '.git/index')).equals(index)).toBe(true);
    expect(git('--no-optional-locks', 'status', '--porcelain')).toBe(status);
  });

  it('compares with the point where a branch started, and refuses odd refs', () => {
    git('checkout', '-q', '-b', 'feature');
    commit('feature work');
    const info = gitInfo(root);
    expect(info).toMatchObject({ problem: null, branch: 'feature', uncommitted: 0, branches: ['main'] });
    expect(info.commits[0]!.subject).toBe('feature work');
    expect(names(review(analyze(root), 'branch:main').functions, 'changed')).toEqual(['load']);
    expect(() => review(analyze(root), '--output=/tmp/x')).toThrow('Git does not know');
    expect(() => review(analyze(root), 'nope')).toThrow('Git does not know');
  });

  it('does not blame untouched files when a mount path or an unrelated tool changes', () => {
    write('api/src/admin.ts', `import { Router } from 'express';
import { db } from './db';
export const admin = Router();
admin.post('/sync', async (req, res) => {
  for (const id of req.body.ids) await db.query('select * from users where id = $1', [id]);
  res.end();
});
`);
    const mounted = (at: string) => `import express from 'express';\nimport { admin } from './admin';\nconst server = express();\nserver.use('${at}', admin);\nserver.listen(2);\n`;
    write('api/src/server.ts', mounted('/v1'));
    commit('admin routes');
    write('api/src/server.ts', mounted('/v2'));
    fs.appendFileSync(path.join(repo, '.git/info/exclude'), 'private.ts\n');
    write('api/src/private.ts', 'export function onlyHere() {\n  return 1;\n}\nonlyHere();\n');
    const r = review(analyze(root), 'HEAD');
    expect(r.files.map((f) => f.path)).toEqual(['src/server.ts']);
    expect(r.endpoints.map((e) => `${e.change} ${e.label}`).sort()).toEqual(['added POST /v2/sync', 'removed POST /v1/sync']);
    expect(r.functions).toEqual([]);
    expect(r.risks).toEqual([]);
  });

  it('explains folders without history', () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'review-plain-'));
    expect(gitInfo(plain).problem).toContain('not in a git repository');
    fs.rmSync(plain, { recursive: true });
  });
});

describe('reviewing pages', () => {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-pages-')));
  const run = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: top, encoding: 'utf8' });
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(top, name)), { recursive: true });
    fs.writeFileSync(path.join(top, name), text);
  };
  const page = (name: string) => `export default function ${name}() {\n  return <p>${name}</p>;\n}\n`;
  const routes = (inner: string) => `import { BrowserRouter, Outlet, Route, Routes } from 'react-router-dom';
import Home from './Home';
import Cart from './Cart';
const Guard = () => <Outlet />;
export default function App() {
  return <BrowserRouter><Routes>${inner}</Routes></BrowserRouter>;
}
`;
  const changes = (folder: string) =>
    review(analyze(path.join(top, folder)), 'HEAD').endpoints.map((e) => `${e.type} ${e.label} ${e.change}${e.gained.map((g) => ` +${g}`).join('')}${e.lost.map((l) => ` -${l}`).join('')}`).sort();

  beforeAll(() => {
    run('init', '-q', '-b', 'main');
    put('web/package.json', '{"dependencies":{"react-router-dom":"7"}}');
    put('web/src/Home.jsx', page('Home'));
    put('web/src/Cart.jsx', page('Cart'));
    put('web/src/App.jsx', routes('<Route path="/" element={<Home />} /><Route path="/cart" element={<Cart />} /><Route path="/old" element={<Home />} />'));
    put('site/package.json', '{"dependencies":{"next":"16"}}');
    put('site/src/pages/index.jsx', page('Index'));
    put('site/src/pages/about.jsx', page('About'));
    run('add', '-A');
    run('commit', '-qm', 'first');
  });
  afterAll(() => fs.rmSync(top, { recursive: true, force: true }));

  it('says nothing when nothing changed, also for a folder inside a Next.js app', () => {
    for (const folder of ['.', 'web', 'web/src', 'site', 'site/src']) expect(changes(folder)).toEqual([]);
    expect(analyze(path.join(top, 'site/src')).graph.stats.pages).toBe(2);
  });
  it('lists pages that were added, removed or put behind a guard', () => {
    put('web/src/App.jsx', routes('<Route path="/" element={<Home />} /><Route element={<Guard />}><Route path="/cart" element={<Cart />} /></Route><Route path="/new" element={<Home />} />'));
    put('site/src/pages/contact.jsx', page('Contact'));
    expect(changes('web')).toEqual(['page /cart rewired +Guard', 'page /new added', 'page /old removed']);
    expect(changes('site/src')).toEqual(['page /contact added']);
  });
  it('keeps the pages of the first app when a second one is added', () => {
    put('web/src/App.jsx', run('show', 'HEAD:web/src/App.jsx'));
    fs.rmSync(path.join(top, 'site/src/pages/contact.jsx'));
    put('shop/package.json', '{"dependencies":{"next":"16"}}');
    put('shop/app/page.jsx', page('Shop'));
    expect(changes('.')).toEqual(['page / added']);
  });
});
