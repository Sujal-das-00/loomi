import { Router } from 'express';
import orders from './orders.js';
import { createCartRouter } from './cart.js';
import { CartService } from '../services/cart.service.js';

export const apiRouter = Router();
apiRouter.use('/orders', orders);
apiRouter.use('/cart', createCartRouter({ cartService: new CartService() }));
