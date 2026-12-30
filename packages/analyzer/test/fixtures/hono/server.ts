import { Hono } from 'hono';

const deals = new Hono();
deals.get('/deals/:id', (c) => c.json({}));
const users = new Hono();
users.post('/users', (c) => c.json({}));
const logs = new Hono();
logs.get('/logs', (c) => c.json([]));

const api = new Hono();
for (const r of [deals, users]) api.route('/', r);
const more = [logs];
more.forEach((r) => api.route('/admin', r));

const app = new Hono();
app.route('/api', api);
const outside = new Hono();
outside.get('/status', (c) => c.json({}));
export default app;
