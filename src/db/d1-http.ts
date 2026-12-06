type D1Parameter = string | number | null | boolean;

export interface D1Result<T = unknown> {
  results?: T[];
  success: boolean;
  error?: string;
  meta: {
    duration: number;
    size_after: number;
    rows_read: number;
    rows_written: number;
    changes?: number;
    last_row_id?: number;
    changed_db?: boolean;
  };
  changes?: number;
  last_row_id?: number;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(columnName?: string): Promise<T | null>;
  run(): Promise<D1Result>;
  all<T = unknown>(): Promise<D1Result<T>>;
  raw<T = unknown>(): Promise<T[]>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  dump(): Promise<ArrayBuffer>;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

interface D1HttpConfig {
  accountId: string;
  databaseId: string;
  apiToken: string;
  timeoutMs?: number;
}

interface D1ApiMeta {
  duration?: number;
  size_after?: number;
  rows_read?: number;
  rows_written?: number;
  changes?: number;
  last_row_id?: number;
  changed_db?: boolean;
}

interface D1ApiResult {
  success: boolean;
  results?: Record<string, unknown>[] | { columns: string[]; rows: unknown[][] };
  meta?: D1ApiMeta;
}

interface D1ApiEnvelope {
  success: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: D1ApiResult[];
}

export class D1HttpError extends Error {
  constructor(message: string, readonly httpStatus?: number, readonly apiCode?: number) {
    super(message);
    this.name = 'D1HttpError';
  }
}

export class D1HttpDatabase implements D1Database {
  private readonly endpoint: string;
  private readonly timeoutMs: number;

  constructor(private readonly config: D1HttpConfig) {
    this.endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/d1/database/${encodeURIComponent(config.databaseId)}`;
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  prepare(query: string): D1PreparedStatement {
    return new D1HttpPreparedStatement(this, query, []);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const batch = statements.map((statement) => {
      if (!(statement instanceof D1HttpPreparedStatement)) {
        throw new TypeError('D1 HTTP batch received a statement from another database client');
      }
      return { sql: statement.sql, params: statement.params };
    });
    const envelope = await this.request('/raw', { batch });
    return (envelope.result ?? []).map((result) => toD1Result<T>(result));
  }

  async exec(query: string): Promise<{ count: number; duration: number }> {
    const result = await this.execute(query, [], '/raw');
    return { count: result.meta.changes ?? 0, duration: result.meta.duration };
  }

  async dump(): Promise<ArrayBuffer> {
    throw new D1HttpError('D1 dump is not available through the runtime query API');
  }

  async execute(sql: string, params: D1Parameter[], path: '/query' | '/raw' = '/query'): Promise<D1Result> {
    const envelope = await this.request(path, { sql, params });
    const result = envelope.result?.[0];
    if (!result) throw new D1HttpError('Cloudflare D1 returned an empty query result');
    return toD1Result(result);
  }

  async executeRaw(sql: string, params: D1Parameter[]): Promise<unknown[][]> {
    const envelope = await this.request('/raw', { sql, params });
    const result = envelope.result?.[0];
    if (!result) throw new D1HttpError('Cloudflare D1 returned an empty query result');
    return rowsAsArrays(result.results);
  }

  private async request(path: '/query' | '/raw', body: unknown): Promise<D1ApiEnvelope> {
    if (!this.config.accountId || !this.config.databaseId || !this.config.apiToken) {
      throw new D1HttpError('Cloudflare D1 connection is not configured');
    }

    let response: Response;
    try {
      response = await fetch(`${this.endpoint}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new D1HttpError('Cloudflare D1 request failed before receiving an HTTP response');
    }

    let envelope: D1ApiEnvelope;
    try {
      envelope = await response.json() as D1ApiEnvelope;
    } catch {
      throw new D1HttpError('Cloudflare D1 returned an invalid response', response.status);
    }

    const apiError = envelope.errors?.[0];
    if (!response.ok || envelope.success !== true || apiError) {
      throw new D1HttpError(
        'Cloudflare D1 rejected the database request',
        response.status,
        apiError?.code,
      );
    }
    return envelope;
  }
}

class D1HttpPreparedStatement implements D1PreparedStatement {
  constructor(
    private readonly database: D1HttpDatabase,
    readonly sql: string,
    readonly params: D1Parameter[],
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new D1HttpPreparedStatement(this.database, this.sql, values.map(serializeParameter));
  }

  async all<T = unknown>(): Promise<D1Result<T>> {
    return this.database.execute(this.sql, this.params) as Promise<D1Result<T>>;
  }

  async first<T = unknown>(columnName?: string): Promise<T | null> {
    const { results } = await this.all<T>();
    const first = results?.[0];
    if (first === undefined) return null;
    if (columnName && first && typeof first === 'object') {
      return (first as Record<string, T>)[columnName] ?? null;
    }
    return first;
  }

  async run(): Promise<D1Result> {
    return this.database.execute(this.sql, this.params);
  }

  async raw<T = unknown>(): Promise<T[]> {
    return this.database.executeRaw(this.sql, this.params) as Promise<T[]>;
  }
}

function serializeParameter(value: unknown): D1Parameter {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint' && Number.isSafeInteger(Number(value))) return Number(value);
  if (value === undefined) return null;
  throw new TypeError(`Unsupported D1 parameter type: ${typeof value}`);
}

function toD1Result<T = unknown>(result: D1ApiResult): D1Result<T> {
  if (!result.success) throw new D1HttpError('Cloudflare D1 query execution failed');
  const meta = result.meta ?? {};
  return {
    results: rowsAsObjects(result.results) as T[],
    success: true,
    meta: {
      duration: meta.duration ?? 0,
      size_after: meta.size_after ?? 0,
      rows_read: meta.rows_read ?? 0,
      rows_written: meta.rows_written ?? 0,
      changes: meta.changes ?? 0,
      last_row_id: meta.last_row_id ?? 0,
      changed_db: meta.changed_db ?? false,
    },
    changes: meta.changes ?? 0,
    last_row_id: meta.last_row_id ?? 0,
  };
}

function rowsAsObjects(results: D1ApiResult['results']): Record<string, unknown>[] {
  if (!results) return [];
  if (Array.isArray(results)) return results;
  const { columns, rows } = results;
  return rows.map((values) => Object.fromEntries(columns.map((column, index) => [column, values[index]])));
}

function rowsAsArrays(results: D1ApiResult['results']): unknown[][] {
  if (!results) return [];
  if (Array.isArray(results)) {
    return results.map((row) => Object.values(row));
  }
  return results.rows;
}
