import { afterEach, describe, expect, it, vi } from 'vitest';
import { canGenerateKeycards, handleRequest } from '../src/index';

afterEach(() => vi.unstubAllGlobals());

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
