import * as orders from '../services/order.service.js';
import { sendReceipt } from '../services/mail.service.js';

export async function checkout(req: any, res: any) {
  const order = await orders.createOrder(req.body, req.user.id);
  sendReceipt(order);
  res.status(201).json({ order });
}

export async function getOrder(req: any, res: any) {
  res.json(await orders.findOrder(req.params.id));
}

export async function cancelOrder(req: any, res: any) {
  await orders.cancel(req.params.id).catch(() => undefined);
  res.status(204).end();
}

export function listPublic(_req: any, res: any) {
  res.json([]);
}
