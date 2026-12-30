import express from 'express';
import helmet from 'helmet';
import { apiRouter } from './routes/index.js';
import { requestLog } from './middleware/log.js';
import { registerHealth } from './routes/health.js';

const app = express();
app.set('trust proxy', 1);
app.get('trust proxy');
app.use(helmet());
app.use(requestLog);
registerHealth(app);
app.use('/api/v1', apiRouter);
app.listen(3000);
