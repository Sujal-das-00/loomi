export const validateBody = (schema: any) => (req: any, _res: any, next: any) => {
  schema.parse(req.body);
  next();
};
