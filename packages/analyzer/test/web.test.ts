import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyze } from '../src/index.js';

const fixture = (name: string) => analyze(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))).graph;
const web = fixture('web');
const next = fixture('next');
const label = (g: typeof web, id: string) => g.nodes.find((n) => n.id === id)!.label;
const pages = (g: typeof web) => Object.fromEntries(g.nodes.filter((n) => n.type === 'page').map((n) => [n.label, n.metadata.chain!.map((c) => label(g, c))]));
const node = (name: string) => web.nodes.find((n) => n.label === name)!;
const from = (name: string) =>
  web.edges
    .filter((e) => label(web, e.source) === name && !['contains', 'routes_to'].includes(e.type))
    .map((e) => `${e.label} ${label(web, e.target)}${e.metadata?.inferred ? ' ?' : ''}`)
    .sort();

describe('pages', () => {
  it('reads nested, index, guarded, lazy and object routes, and leaves out redirects', () => {
    expect(pages(web)).toEqual({
      '/login': ['LoginPage'],
      '/': ['Layout', 'Home'],
      '/products': ['Layout', 'RequireUser', 'ProductsPage'],
      '/products/:id': ['Layout', 'ProductPage'],
      '/reports': ['Layout', 'ReportsPage'],
      '/audit': ['Layout', 'AuditPage'],
      '/admin/audit': ['Shell', 'AuditPage'],
      '/admin/late': ['Shell', 'ReportsPage'],
    });
    expect(node('/products').metadata.shell).toBe(node('App').id);
  });
  it('reads Next.js pages with their layouts, but not pages shown over others', () => {
    expect(pages(next)).toEqual({
      '/': ['RootLayout', 'Page'],
      '/orders/:id': ['RootLayout', 'layout', 'OrderPage'],
      '/about': ['MyApp', 'About'],
    });
    expect(next.nodes.find((n) => n.label === 'layout')!.metadata.role).toBe('component');
  });
  it('does not claim that the component holding the routes renders every page', () => {
    expect(from('App')).toEqual(['renders AuthProvider']);
  });
});

describe('components', () => {
  it('follows event handlers and callback props', () => {
    expect(from('ProductForm')).toEqual(['onSubmit ProductForm.save']);
    expect(from('ProductsPage')).toEqual(['onSaved ProductsPage.reload', 'renders ProductForm']);
  });
  it('lists props, state and when effects run', () => {
    expect(node('ProductForm').metadata.props).toEqual(['onSaved', '…rest']);
    expect(node('ProductPage').metadata.props).toEqual(['id']);
    expect(node('ProductsPage').metadata.state!.map((s) => s.label)).toEqual(['page', 'items']);
    expect(node('ProductsPage').metadata.effects!.map((s) => s.label)).toEqual(['when page changes']);
    expect(node('AuthProvider').metadata.effects!.map((s) => s.label)).toEqual(['once, when first shown']);
    expect(node('ProductPage').metadata.effects!.map((s) => s.label)).toEqual(['after every render']);
  });
  it('follows shared state from the reader to its provider', () => {
    expect(from('useAuth')).toEqual(['reads AuthContext']);
    expect(from('AuthContext')).toEqual(['provided by AuthProvider']);
    expect(from('LoginPage')).toEqual([' useAuth', 'onClick AuthProvider.login ?']);
  });
  it('does not call browser callbacks unused, and says which files it cannot draw', () => {
    expect(web.nodes.filter((n) => n.metadata.riskFlags.includes('DEAD_FUNCTION')).map((n) => n.label)).toEqual([]);
    expect(web.notices).toEqual(['1 .svelte file(s) are not drawn. React and Next.js are supported so far.']);
  });
});

describe('requests', () => {
  it('sends each request to the endpoint with the same verb, through helpers and base URLs', () => {
    expect(from('api.products')).toEqual(['GET GET /api/v1/products', 'params query']);
    expect(from('api.addProduct')).toEqual(['POST POST /api/v1/products']);
    expect(from('api.product')).toEqual(['GET GET /api/v1/products/:id']);
    expect(from('api.stats')).toEqual(['GET GET /api/v1/products/stats']);
    expect(from('api.me')).toEqual(['GET GET /api/v1/auth/me']);
  });
  it('keeps another company\'s address apart from its own', () => {
    expect(from('api.weather')).toEqual(['GET api.weather.test']);
  });
});

describe('routers mounted in a loop', () => {
  const hono = fixture('hono');
  const target = (name: string) => hono.edges.filter((e) => label(hono, e.source) === name && e.type === 'data_flow').map((e) => label(hono, e.target));
  it('gives each router its full path', () => {
    expect(hono.nodes.filter((n) => n.type === 'endpoint').map((n) => n.label).sort()).toEqual(['GET /api/admin/logs', 'GET /api/deals/:id', 'GET /status', 'POST /api/users']);
  });
  it('connects requests to them, also when a proxy removes /api', () => {
    expect(target('load')).toEqual(['GET /api/deals/:id']);
    expect(target('status')).toEqual(['GET /status']);
  });
  it('reads the verb of a helper that posts only when it is given a body', () => {
    for (const name of ['addUser', 'addByAct', 'addByAsk']) expect(target(name)).toEqual(['POST /api/users']);
    for (const name of ['readLogs', 'askLogs']) expect(target(name)).toEqual(['GET /api/admin/logs']);
    expect(hono.edges.filter((e) => label(hono, e.source) === 'patchLogs' && e.type === 'data_flow').map((e) => `${e.label} ${label(hono, e.target)}`)).toEqual(['PATCH /api/admin/logs']);
  });
  it('follows helpers that put a fixed start before the path they are given', () => {
    for (const name of ['template', 'constant', 'sum', 'fromEnv', 'byId']) expect([name, target(name)]).toEqual([name, ['GET /api/deals/:id']]);
    expect(target('byQuery')).toEqual(['GET /api/admin/logs']);
    // Each helper stands aside once its callers show the real address.
    for (const name of ['viaTemplate', 'viaConstant', 'viaSum', 'viaEnv']) expect([name, target(name)]).toEqual([name, []]);
  });
  it('does not connect another company\'s address to its own endpoints', () => {
    expect(target('partner').filter((t) => /^GET /.test(t))).toEqual([]);
    expect(target('viaPartner')).toEqual(['api.partner.test']);
  });
  it('does not mistake the default value of a context for a component', () => {
    expect(hono.nodes.filter((n) => n.label === 'ToastCtx').map((n) => n.type)).toEqual(['state']);
  });
});
