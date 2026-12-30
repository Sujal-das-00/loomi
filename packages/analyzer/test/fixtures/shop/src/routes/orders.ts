import { Router } from 'express';
import * as controller from '../controllers/order.controller.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { checkoutSchema } from '../lib/schemas.js';

const router = Router();
router.get('/public', controller.listPublic);
router.use(authMiddleware);
router.post('/checkout', validateBody(checkoutSchema), controller.checkout);
router
  .route('/:id')
  .get(asyncHandler(controller.getOrder))
  .delete(controller.cancelOrder);
export default router;
