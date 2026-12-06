import { afterEach, describe, expect, it, vi } from 'vitest';
import { D1HttpDatabase, D1HttpError } from '../src/db/d1-http';

const config = {
  accountId: 'account-id',
  databaseId: 'database-id',
  apiToken: 'server-only-token',
};

afterEach(() => vi.unstubAllGlobals());

describe('Cloudflare D1 HTTP adapter', () => {
  it('sends parameterized queries to the D1 query endpoint and maps object rows', async () => {
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      success: true,
      errors: [],
      result: [{
        success: true,
        results: [{ keycard_code: 'TEST123456', status: 'active' }],
        meta: { duration: 1.5, rows_read: 1, rows_written: 0, size_after: 4096 },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', mockFetch);

    const db = new D1HttpDatabase(config);
    const result = await db.prepare('SELECT keycard_code, status FROM keycards WHERE keycard_code = ?')
      .bind('TEST123456')
      .all<{ keycard_code: string; status: string }>();

    expect(result.results).toEqual([{ keycard_code: 'TEST123456', status: 'active' }]);
    expect(result.meta.rows_read).toBe(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(String(url)).toBe('https://api.cloudflare.com/client/v4/accounts/account-id/d1/database/database-id/query');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer server-only-token');
    expect(JSON.parse(String(init?.body))).toEqual({
      sql: 'SELECT keycard_code, status FROM keycards WHERE keycard_code = ?',
      params: ['TEST123456'],
    });
  });

  it('preserves D1 batch order and maps raw rows to objects', async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({
      success: true,
      errors: [],
      result: [
        { success: true, results: { columns: ['status'], rows: [] }, meta: { changes: 1, rows_written: 1 } },
        { success: true, results: { columns: ['keycard_code', 'status'], rows: [['TEST123456', 'active']] }, meta: { changes: 1, rows_written: 1 } },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', mockFetch);

    const db = new D1HttpDatabase(config);
    const result = await db.batch([
      db.prepare('UPDATE keycards SET status = ? WHERE keycard_code = ?').bind('active', 'ADMIN12345'),
      db.prepare('INSERT INTO keycards (keycard_code, status) VALUES (?, ?) RETURNING keycard_code, status').bind('TEST123456', 'active'),
    ]);

    expect(result[0].changes).toBe(1);
    expect(result[1].results).toEqual([{ keycard_code: 'TEST123456', status: 'active' }]);
    expect(String(mockFetch.mock.calls[0][0])).toBe('https://api.cloudflare.com/client/v4/accounts/account-id/d1/database/database-id/raw');
    expect(JSON.parse(String(mockFetch.mock.calls[0][1]?.body))).toEqual({
      batch: [
        { sql: 'UPDATE keycards SET status = ? WHERE keycard_code = ?', params: ['active', 'ADMIN12345'] },
        { sql: 'INSERT INTO keycards (keycard_code, status) VALUES (?, ?) RETURNING keycard_code, status', params: ['TEST123456', 'active'] },
      ],
    });
  });

  it('does not include the API token in surfaced errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: false,
      errors: [{ code: 10000, message: 'rate limited' }],
      result: [],
    }), { status: 429, headers: { 'Content-Type': 'application/json' } })));

    const query = new D1HttpDatabase(config).prepare('SELECT 1').all();
    await expect(query).rejects.toBeInstanceOf(D1HttpError);
    await expect(query).rejects.toThrow('Cloudflare D1 rejected the database request');
  });
});
