import { prisma } from '../../lib/prisma';
export default async function handler(req, res) {
  await Promise.all(req.body.users.map(async (user) => {
    await prisma.user.update({ where: { id: user.id }, data: user });
  }));
  res.json({ ok: true });
}
