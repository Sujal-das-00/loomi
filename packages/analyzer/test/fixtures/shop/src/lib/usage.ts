import renamed, { helper as aliased } from './helpers.js';
import { loadMany, totals, ping, label, pairUp, archive } from '../services/order.service.js';

export const table = { a: aliased, renamed };
export const jobs = [loadMany, totals, ping, label, pairUp, archive];

/** Dead: nothing mentions it. */
export function orphan() {
  return orphan;
}

/** Control-flow sample. */
export async function flowSample(items: number[]) {
  let total = 0;
  for (const item of items) {
    if (item < 0) continue;
    if (item > 100) break;
    total += item;
  }
  try {
    await aliased();
  } catch (error) {
    return -1;
  }
  return total;
}
flowSample([1]);
function send(value: unknown) {
  return value;
}
export async function respond() {
  return send(await aliased());
}
respond();
