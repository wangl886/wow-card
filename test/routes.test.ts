import { afterEach, describe, expect, it, vi } from 'vitest';
import { canGenerateKeycards, handleRequest } from '../src/index';
import type { Keycard, PermissionConfig } from '../src/db/schema';
import { KeycardDB } from '../src/db/operations';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('legacy API contract', () => {
  it('keeps the root health response', async () => {
    const response = await handleRequest(new Request('https://api.example.test/'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: {} });
  });

  it('keeps the health endpoint', async () => {
    const response = await handleRequest(new Request('https://api.example.test/health'));
    const payload = await response.json() as any;
    expect(response.status).toBe(200);
    expect(payload).toMatchObject({ success: true, data: { status: '系统运行正常' } });
    expect(typeof payload.data.timestamp).toBe('string');
  });

  it('validates the same versioned auth route before accessing D1', async () => {
    const response = await handleRequest(new Request('https://api.example.test/api/v1/keycards/test/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: 'diagnostic', challenge: 'invalid' }),
    }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false, error: '授权请求格式错误' });
  });

  it('supports the existing cross-origin preflight contract', async () => {
    const response = await handleRequest(new Request('https://api.example.test/api/v1/keycards/TEST123456/verify', {
      method: 'OPTIONS',
    }));

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
  });

  it('removes the legacy points API', async () => {
    const response = await handleRequest(new Request('https://api.example.test/api/v1/points/current?keycard_code=TEST123456'));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ success: false, error: '接口不存在' });
  });

  it('keeps card generation behind the administrator check', async () => {
    expect(canGenerateKeycards('admin')).toBe(true);
    expect(canGenerateKeycards('active')).toBe(false);
    expect(canGenerateKeycards('disabled')).toBe(false);
  });
});

describe('custom permission duration', () => {
  function mockCard(permissions: PermissionConfig[]) {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'test-account');
    vi.stubEnv('CLOUDFLARE_D1_DATABASE_ID', 'test-db');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'test-token');
    const card: Keycard = {
      keycard_code: 'TESTCARD01', status: 'active', created_at: '2026-01-01T00:00:00.000Z',
      first_verified_at: permissions[0].granted_at, permissions: JSON.stringify(permissions),
      bound_devices: '[]', current_device: '', total_logins: 0, last_login_at: null,
      notes: null, created_by: null, last_unbind_at: null,
    };
    const admin = { ...card, keycard_code: 'TESTADMIN1', status: 'admin' };
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => {
      const { sql, params } = JSON.parse(String(init.body));
      let results: Array<Keycard | { keycard_code: string }> = [];
      if (sql.startsWith('select')) {
        results = [params[0] === admin.keycard_code ? admin : card];
      } else if (sql.includes('"first_verified_at" =')) {
        [card.first_verified_at, card.permissions] = params;
      } else if (sql.includes('"permissions" =')) {
        card.permissions = params[0];
      } else if (sql.includes('returning')) {
        results = [{ keycard_code: card.keycard_code }];
      }
      return Response.json({ success: true, result: [{ success: true, results }] });
    }));
    return card;
  }

  function editPermission(type: string, days?: unknown, useRemainingDays = false) {
    return handleRequest(new Request('https://api.example.test/api/v1/admin/keycards/TESTCARD01/manage', {
      method: 'PUT',
      headers: { Authorization: 'Bearer TESTADMIN1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissions: [{
        name: 1, type, ...(useRemainingDays ? { remaining_days: days } : { days }), is_active: true,
      }] }),
    }));
  }

  it('preserves an adjusted expiry when saving the same duration and recalculates when days change', async () => {
    const granted_at = '2026-01-01T00:00:00.000Z';
    const expires_at = '2026-01-07T00:00:00.000Z';
    const card = mockCard([{ name: 1, type: 'custom', days: 7, granted_at, expires_at, is_active: true }]);

    expect((await editPermission('custom', 7)).status).toBe(200);
    expect(JSON.parse(card.permissions)[0]).toMatchObject({ type: 'custom', days: 7, expires_at });

    expect((await editPermission('custom', 10)).status).toBe(200);
    expect(JSON.parse(card.permissions)[0]).toMatchObject({ type: 'custom', days: 10, expires_at: '2026-01-11T00:00:00.000Z' });

    expect((await editPermission('permanent')).status).toBe(200);
    expect(JSON.parse(card.permissions)[0]).toEqual({ name: 1, type: 'permanent', granted_at, expires_at: null, is_active: true });
  });

  it('rejects invalid days before updating the card', async () => {
    const card = mockCard([{ name: 1, type: 'monthly', granted_at: null, expires_at: null, is_active: true }]);
    const original = card.permissions;
    for (const days of [undefined, 0, -1, 1.5, '7', 365001]) {
      expect((await editPermission('custom', days)).status).toBe(400);
      expect((await editPermission('custom', days, true)).status).toBe(400);
    }
    expect(card.permissions).toBe(original);
  });

  it('keeps the exact expiry on a default value and applies a changed remaining duration from the save time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-05T12:00:00.000Z'));
    const granted_at = '2026-01-01T00:00:00.000Z';
    const expires_at = '2026-01-08T00:00:00.000Z';
    const card = mockCard([{ name: 1, type: 'monthly', granted_at, expires_at, is_active: true }]);

    expect((await editPermission('custom', null, true)).status).toBe(200);
    expect(JSON.parse(card.permissions)[0]).toMatchObject({ type: 'custom', days: 3, granted_at, expires_at });

    expect((await editPermission('custom', 5, true)).status).toBe(200);
    expect(JSON.parse(card.permissions)[0]).toMatchObject({
      type: 'custom', days: 5, granted_at, expires_at: '2026-01-10T12:00:00.000Z',
    });

    vi.setSystemTime(new Date('2026-01-11T00:00:00.000Z'));
    expect((await editPermission('custom', null, true)).status).toBe(200);
    expect(JSON.parse(card.permissions)[0].expires_at).toBe('2026-01-10T12:00:00.000Z');
  });

  it('starts an unactivated custom duration on first verification', async () => {
    const card = mockCard([{ name: 1, type: 'monthly', granted_at: null, expires_at: null, is_active: true }]);
    expect((await editPermission('custom', 7, true)).status).toBe(200);
    expect(JSON.parse(card.permissions)[0]).toMatchObject({ type: 'custom', days: 7, expires_at: null });

    const response = await handleRequest(new Request('https://api.example.test/api/v1/keycards/TESTCARD01/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: 'test-device' }),
    }));
    expect(response.status).toBe(200);
    const { granted_at, expires_at } = JSON.parse(card.permissions)[0];
    expect(Date.parse(expires_at) - Date.parse(granted_at)).toBe(7 * 86_400_000);
  });
});

describe('keycard generation key', () => {
  const generate = (body: Record<string, unknown>, authorization = 'Bearer TESTADMIN1') => handleRequest(new Request('https://api.example.test/api/v1/keycards/generate', {
    method: 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      permissions: [{ name: 1, type: 'monthly' }],
      count: 2,
      creator_keycard_code: 'TESTADMIN1',
      generate_key: 'wow2026',
      ...body,
    }),
  }));

  function mockCreator(creator?: Partial<Keycard>) {
    const card: Keycard = {
      keycard_code: 'TESTADMIN1', status: 'admin', created_at: '2026-01-01T00:00:00.000Z',
      first_verified_at: null, permissions: '[]', bound_devices: '[]', current_device: '',
      total_logins: 0, last_login_at: null, notes: null, created_by: null, last_unbind_at: null,
      ...creator,
    };
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'test-account');
    vi.stubEnv('CLOUDFLARE_D1_DATABASE_ID', 'test-db');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'test-token');
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const { sql, params } = JSON.parse(String(init?.body));
      expect(sql).toContain('from "keycards" where "keycards"."keycard_code" = ? limit ?');
      return Response.json({
        success: true,
        result: [{
          success: true,
          results: creator === undefined ? [] : [card],
          meta: { duration: 1, rows_read: 1, rows_written: 0, size_after: 0 },
        }],
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const createKeycards = vi.spyOn(KeycardDB.prototype, 'createKeycards').mockResolvedValue([
      { ...card, keycard_code: 'GENERATED1', created_by: card.keycard_code },
      { ...card, keycard_code: 'GENERATED2', created_by: card.keycard_code },
    ]);
    return { fetchMock, createKeycards };
  }

  it('generates keycards when the key is the exact string', async () => {
    const { createKeycards } = mockCreator({});
    const response = await generate({});

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { message: '卡密生成成功', data: {
      code: 'GENERATED1', codes: ['GENERATED1', 'GENERATED2'], created_by: 'TESTADMIN1', count: 2,
    } } });
    expect(createKeycards).toHaveBeenCalledTimes(1);
    expect(createKeycards).toHaveBeenCalledWith([{ name: 1, type: 'monthly' }], 'TESTADMIN1', 2);
  });

  it.each([
    ['missing', { generate_key: undefined }],
    ['wrong case', { generate_key: 'WOW2026' }],
    ['with whitespace', { generate_key: ' wow2026 ' }],
    ['incompatible type', { generate_key: 2026 }],
  ])('rejects a %s key without reading or writing the database', async (_name, body) => {
    const { fetchMock, createKeycards } = mockCreator({});
    const response = await generate(body);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false, error: '生成密钥无效' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(createKeycards).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<Keycard> | undefined, number]>([
    ['a disabled card', { status: 'disabled' }, 403],
    ['a regular card', { status: 'active' }, 403],
    ['an expired card', { status: 'expired' }, 403],
    ['a missing card', undefined, 404],
  ])('rejects a valid key when the creator is %s', async (_name, creator, status) => {
    const { createKeycards } = mockCreator(creator);
    const response = await generate({});
    expect(response.status).toBe(status);
    expect(createKeycards).not.toHaveBeenCalled();
  });

  it('rejects invalid requests even with a valid key', async () => {
    const { fetchMock, createKeycards } = mockCreator({});
    expect((await generate({ count: 0 })).status).toBe(400);
    expect((await generate({ permissions: [] })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(createKeycards).not.toHaveBeenCalled();
  });
});
