import 'reflect-metadata';
import * as dotenv from 'dotenv';
dotenv.config();
import { DataSource } from 'typeorm';
import { dataSourceOptions } from './data-source';

// Runs pending migrations (used by Docker / production deploys).
(async () => {
  const ds = new DataSource(dataSourceOptions as any);
  await ds.initialize();
  const ran = await ds.runMigrations();
  console.log(ran.length ? `Applied: ${ran.map((m) => m.name).join(', ')}` : 'Database is up to date.');
  await ds.destroy();
})().catch((e) => { console.error(e); process.exit(1); });
