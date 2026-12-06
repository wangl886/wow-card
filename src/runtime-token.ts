import type { PermissionConfig } from './db/schema';

export const RUNTIME_TTL_MS = 90_000;

export function validRuntimeRequest(code: string, device: unknown, challenge: unknown): device is string {
	return /^[A-Z0-9]{10}$/.test(code) && typeof device === 'string' && device.length > 0 && device.length <= 256 &&
		device === device.trim() && typeof challenge === 'string' && /^[a-f0-9]{64}$/.test(challenge);
}

// 私钥仅从服务器环境变量读取；客户端只持有对应公钥。
export async function signRuntimeToken(privateKey: string, account: string, device: string, challenge: string, permissions: PermissionConfig[]) {
	const key = await crypto.subtle.importKey('jwk', JSON.parse(privateKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
	const issuedAt = Date.now();
	const grants = permissions.filter(p => p.is_active && Number.isInteger(p.name) && p.name >= 1 && p.name <= 5 &&
		(p.expires_at === null || Date.parse(p.expires_at) > issuedAt));
	if (!grants.length) throw new Error('No active runtime permissions');
	const expiresAt = Math.min(issuedAt + RUNTIME_TTL_MS, ...grants.map(p => p.expires_at === null ? Infinity : Date.parse(p.expires_at)));
	const payload = JSON.stringify({ version: 1, audience: 'wow-ahk-runtime', account, device, challenge, issuedAt, expiresAt, permissions: grants.map(p => p.name) });
	const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(payload));
	return { payload, signature: Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, '0')).join('') };
}
