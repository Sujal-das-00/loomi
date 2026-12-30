import { pool } from '../db/pool.js';
import { stripe } from '../lib/stripe.js';

export async function createOrder(input: any, userId: string) {
  // N+1: a query per item.
  for (const item of input.items) {
    await pool.query('SELECT * FROM products WHERE id = $1', [item.productId]);
  }
  await stripe.paymentIntents.create({ amount: input.total });
  const { rows } = await pool.query('INSERT INTO orders (user_id) VALUES ($1) RETURNING *', [userId]);
  return rows[0];
}

export async function findOrder(id: string) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [id]);
  return rows[0];
}

export async function cancel(id: string) {
  await pool.query('UPDATE orders SET status = $1 WHERE id = $2', ['cancelled', id]);
}

/** N+1 hidden one call away. */
export async function loadMany(ids: string[]) {
  return Promise.all(ids.map((id) => findOrder(id)));
}

/** Near miss: the query is the iterable, so it runs once. */
export async function totals() {
  let sum = 0;
  for (const row of (await pool.query('SELECT total FROM orders')).rows) {
    sum += row.total;
  }
  return sum;
}

/** Near miss: retrying one request is not N+1. */
export async function ping() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch('https://status.example.com/ping');
    if (response.ok) return true;
  }
  return false;
}

/** Near miss: no I/O in the loop. */
export function label(rows: any[]) {
  const map = new Map();
  for (const row of rows) map.get(row.id);
  return map;
}

/** Near miss: `rows` is data that was already fetched. */
export async function pairUp(ids: string[]) {
  const rows = await stripeRows();
  return ids.map((id) => {
    const row = rows.find((r: any) => r.id === id);
    return { id, row };
  });
}
async function stripeRows(): Promise<any> {
  return (await pool.query('SELECT * FROM charges')).rows;
}

/** A thin helper: the query belongs to whoever wrote the SQL. */
async function run(sql: string, params: unknown[]) {
  return pool.query(sql, params);
}
export async function archive(id: string) {
  await run('UPDATE archives SET at = now() WHERE id = $1', [id]);
}
