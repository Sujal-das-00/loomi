import { Router } from 'express';
export function createCartRouter({ cartService }: any) {
  const router = Router();
  router.put('/', async (req, res) => {
    try {
      res.json(await cartService.replaceCart(req.body.items));
    } catch (error) {
      res.status(500).json({ error });
    }
  });
  return router;
}
