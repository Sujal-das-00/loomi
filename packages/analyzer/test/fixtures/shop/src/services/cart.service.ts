import { pool } from '../db/pool.js';
export class CartService {
  async replaceCart(items: any[]) {
    this.check(items);
    await pool.query('DELETE FROM cart_items');
    return items;
  }
  private check(items: any[]) {
    if (!items.length) throw new Error('empty');
  }
  neverCalled() {
    return 1;
  }
}
