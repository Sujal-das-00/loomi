import { z } from 'zod';
export const checkoutSchema = z.object({}).refine((order: any) => order.items.length > 0);
