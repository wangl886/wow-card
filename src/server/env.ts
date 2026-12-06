import { D1HttpDatabase } from '../db/d1-http';
import type { Env } from '../types';

export function createRuntimeEnv(): Env {
  return {
    DB: new D1HttpDatabase({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? '',
      databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID ?? '',
      apiToken: process.env.CLOUDFLARE_API_TOKEN ?? '',
    }),
    RUNTIME_SIGNING_PRIVATE_KEY: process.env.RUNTIME_SIGNING_PRIVATE_KEY,
  };
}
