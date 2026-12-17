import type { D1Database } from './db/d1-http';
export type { D1Database } from './db/d1-http';
export type { PermissionConfig } from './db/schema';

export enum PermissionType {
  TEMPORARY = 'temporary',
  MONTHLY = 'monthly',
  QUARTERLY = 'quarterly',
  HALFYEARLY = 'halfyearly',
  YEARLY = 'yearly',
  PERMANENT = 'permanent',
  CUSTOM = 'custom',
}

export enum KeycardStatus {
  ACTIVE = 'active',
  EXPIRED = 'expired',
  DISABLED = 'disabled',
  ADMIN = 'admin',
}

export interface Keycard {
  keycard_code: string;
  status: KeycardStatus;
  created_at: string;
  first_verified_at: string | null;
  permissions: string;
  bound_devices: string;
  current_device: string;
  total_logins: number;
  last_login_at: string | null;
  notes: string | null;
  created_by: string | null;
  last_unbind_at: string | null;
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface Env {
  DB: D1Database;
  RUNTIME_SIGNING_PRIVATE_KEY?: string;
}
