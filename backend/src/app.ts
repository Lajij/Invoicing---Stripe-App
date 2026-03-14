import express from 'express';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { jwtVerify } from './middleware/jwtVerify.js';
import { requestLogger } from './middleware/requestLogger.js';
import { errorHandler } from './middleware/errorHandler.js';
import { billingRouter } from './routes/billing.js';
import { webhookRouter } from './routes/webhooks.js';

const app = express();

// Webhook route needs raw body for Stripe signature verification
app.use('/webhooks', express.raw({ type: 'application/json' }));

// All other routes use JSON body parser
app.use(express.json());

// Request logging on all routes
app.use(requestLogger);

// JWT verification on all routes (skips /webhooks/stripe internally)
app.use(jwtVerify);

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Mount route modules
app.use('/billing', billingRouter);
app.use('/webhooks', webhookRouter);

// Catch-all error handler
app.use(errorHandler);

// Start server when running directly (not as Vercel function)
if (env.NODE_ENV !== 'production') {
  app.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'Platform Billing backend running');
  });
}

export default app;
