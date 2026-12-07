import 'reflect-metadata';
import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { join } from 'path';
import { ALL_ENTITIES } from '../entities';

dotenv.config();

export const dataSourceOptions = {
  type: 'postgres' as const,
  url: process.env.DATABASE_URL,
  entities: ALL_ENTITIES as any[],
  migrations: [join(__dirname, 'migrations', '*.{ts,js}')],
  synchronize: false,
  migrationsRun: false,
};

// Used by the TypeORM CLI (npm run migration:*)
export default new DataSource(dataSourceOptions);
