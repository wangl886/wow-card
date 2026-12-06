import { describe, expect, it } from 'vitest';
import { RUNTIME_TTL_MS, signRuntimeToken, validRuntimeRequest } from '../src/runtime-token';
import type { PermissionConfig } from '../src/db/schema';

describe('runtime authorization token', () => {
  it('keeps the challenge contract and signs a short-lived P-256 token', async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const privateKey = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
    const account = 'TEST123456';
    const device = 'test-device';
    const challenge = 'a'.repeat(64);
    const permissions: PermissionConfig[] = [
      { name: 1, type: 'permanent', granted_at: null, expires_at: null, is_active: true },
    ];

    expect(validRuntimeRequest(account, device, challenge)).toBe(true);
    const token = await signRuntimeToken(privateKey, account, device, challenge, permissions);
    const claims = JSON.parse(token.payload);
    const signature = Uint8Array.from(token.signature.match(/../g)!, (byte) => Number.parseInt(byte, 16));

    expect(claims).toMatchObject({ account, device, challenge, permissions: [1] });
    expect(claims.expiresAt - claims.issuedAt).toBeLessThanOrEqual(RUNTIME_TTL_MS);
    expect(await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.publicKey,
      signature,
      new TextEncoder().encode(token.payload),
    )).toBe(true);
  });

  it('rejects malformed authorization challenges and inactive-only grants', async () => {
    expect(validRuntimeRequest('bad', 'test-device', 'a'.repeat(64))).toBe(false);
    expect(validRuntimeRequest('TEST123456', ' test-device ', 'a'.repeat(64))).toBe(false);
    expect(validRuntimeRequest('TEST123456', 'test-device', 'invalid')).toBe(false);

    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const privateKey = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
    await expect(signRuntimeToken(privateKey, 'TEST123456', 'test-device', 'a'.repeat(64), [
      { name: 1, type: 'permanent', granted_at: null, expires_at: null, is_active: false },
    ])).rejects.toThrow('No active runtime permissions');
  });
});
