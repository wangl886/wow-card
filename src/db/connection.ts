import { drizzle } from 'drizzle-orm/d1';
import type { D1Database } from '../types';
import * as schema from './schema';

export function createDbConnection(d1Database: D1Database) {
  return drizzle(d1Database, { schema });
}

export type DbConnection = ReturnType<typeof createDbConnection>;
