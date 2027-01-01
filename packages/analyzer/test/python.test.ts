import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyze } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pythonFixture = path.join(here, 'fixtures', 'python');

describe('Python analyzer', () => {
  it('maps FastAPI routes, cross-file calls, DB/HTTP effects, risks, and control flow', () => {
    const analysis = analyze(pythonFixture);
    const { graph } = analysis;

    expect(graph.stats.files).toBe(2);
    expect(graph.stats.endpoints).toBe(2);
    expect(graph.nodes.some((n) => n.type === 'endpoint' && n.label === 'GET /orders')).toBe(true);
    expect(graph.nodes.some((n) => n.type === 'endpoint' && n.label === 'POST /orders/sync')).toBe(true);

    const getOrders = graph.nodes.find((n) => n.label === 'get_orders');
    const listOrders = graph.nodes.find((n) => n.label === 'list_orders_with_items');
    const fetchItems = graph.nodes.find((n) => n.label === 'fetch_items');
    const unused = graph.nodes.find((n) => n.label === 'unused_helper');

    expect(getOrders).toBeDefined();
    expect(listOrders).toBeDefined();
    expect(fetchItems).toBeDefined();
    expect(unused?.metadata.riskFlags).toContain('DEAD_FUNCTION');

    // Cross-file call edges
    expect(graph.edges.some((e) => e.source === getOrders!.id && e.target === listOrders!.id && e.type === 'calls')).toBe(true);
    expect(graph.edges.some((e) => e.source === listOrders!.id && e.target === fetchItems!.id && e.type === 'calls')).toBe(true);

    // Transitive N+1 loop risk detected
    expect(listOrders?.metadata.riskFlags).toContain('N_PLUS_ONE_LOOP');

    // External API node detected
    expect(graph.nodes.some((n) => n.type === 'external_api' && n.label === 'api.example.com')).toBe(true);

    // Control flow graph built on demand
    const flow = analysis.flow(listOrders!.id);
    expect(flow).not.toBeNull();
    expect(flow!.nodes.some((n) => n.kind === 'loop')).toBe(true);
    expect(flow!.nodes.some((n) => n.kind === 'return')).toBe(true);

    // Source lookup works
    expect(analysis.source('app.py')).toContain('@router.get("/orders")');
    expect(analysis.source('missing.py')).toBeNull();
  });
});
