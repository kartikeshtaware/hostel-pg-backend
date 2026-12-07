import 'reflect-metadata';
import * as dotenv from 'dotenv';
dotenv.config();
import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap';

async function main() {
  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32))
    throw new Error('JWT_SECRET must be set to a random value of at least 32 characters in production.');
  const app = await createApp();
  const port = parseInt(process.env.PORT || '4000', 10);
  await app.listen(port, '0.0.0.0');
  new Logger('Bootstrap').log(`API running on http://localhost:${port}/api/v1  (docs: /api/docs)`);
}
main();
