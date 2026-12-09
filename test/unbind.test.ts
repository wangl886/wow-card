import { describe, expect, it } from 'vitest';
import { KeycardDB } from '../src/db/operations';
import type { Keycard } from '../src/db/schema';

const card = (overrides: Partial<Keycard> = {}): Keycard => ({
	keycard_code: 'NORMAL1234',
	status: 'active',
	created_at: '2026-01-01T00:00:00.000Z',
	first_verified_at: '2026-01-01T00:00:00.000Z',
	permissions: JSON.stringify([
		{ name: 1, type: 'monthly', granted_at: '2026-01-01T00:00:00.000Z', expires_at: '2026-06-01T00:00:00.000Z', is_active: true },
	]),
	bound_devices: '["device-a"]',
	current_device: 'device-a',
	total_logins: 1,
	last_login_at: '2026-01-01T00:00:00.000Z',
	notes: null,
	created_by: null,
	last_unbind_at: null,
	...overrides,
});

const databaseFor = (record: Keycard) => ({
	select: () => ({
		from: () => ({
			where: () => ({ limit: async () => [{ ...record }] }),
		}),
	}),
	update: () => ({
		set: (changes: Partial<Keycard>) => ({
			where: () => ({ returning: async () => {
				Object.assign(record, changes);
				return [{ keycard_code: record.keycard_code }];
			} }),
		}),
	}),
}) as any;

describe('device unbind billing', () => {
	it('unbinds the active device even when the request comes from a different device', async () => {
		const record = card({ current_device: 'old-computer' });
		const db = new KeycardDB(databaseFor(record));

		const result = await db.unbindDeviceWithLimit(record.keycard_code, new Date('2026-05-04T14:00:00.000Z'));

		expect(result).toMatchObject({ success: true, deductedDays: 0 });
		expect(record.current_device).toBe('');
	});

	it('gives the first daily unbind for free and deducts one day on each later unbind', async () => {
		const record = card();
		const db = new KeycardDB(databaseFor(record));
		const originalExpiry = JSON.parse(record.permissions)[0].expires_at as string;
		const firstAt = new Date('2026-05-04T14:00:00.000Z'); // UTC+8 22:00

		const first = await db.unbindDeviceWithLimit(record.keycard_code, firstAt);
		expect(first).toMatchObject({ success: true, deductedDays: 0 });
		expect(JSON.parse(record.permissions)[0].expires_at).toBe(originalExpiry);

		record.current_device = 'device-a';
		const secondAt = new Date('2026-05-04T14:01:00.000Z');
		const second = await db.unbindDeviceWithLimit(record.keycard_code, secondAt);
		expect(second).toMatchObject({ success: true, deductedDays: 1 });
		expect(Date.parse(JSON.parse(record.permissions)[0].expires_at)).toBe(Date.parse(originalExpiry) - 86_400_000);

		record.current_device = 'device-a';
		const third = await db.unbindDeviceWithLimit(record.keycard_code, new Date('2026-05-04T14:02:00.000Z'));
		expect(third).toMatchObject({ success: true, deductedDays: 1 });
		expect(Date.parse(JSON.parse(record.permissions)[0].expires_at)).toBe(Date.parse(originalExpiry) - 2 * 86_400_000);
	});

	it('resets the free unbind at 06:00 UTC+8', async () => {
		const record = card({ last_unbind_at: '2026-05-04T21:59:00.000Z' });
		const db = new KeycardDB(databaseFor(record));
		const result = await db.unbindDeviceWithLimit(record.keycard_code, new Date('2026-05-04T22:00:00.000Z'));
		expect(result).toMatchObject({ success: true, deductedDays: 0 });
	});

	it('does not deduct time from test or permanent cards', async () => {
		const testCard = card({ keycard_code: 'CTEST12345' });
		const permanentCard = card({
			keycard_code: 'PERMA12345',
			permissions: JSON.stringify([
				{ name: 1, type: 'permanent', granted_at: null, expires_at: null, is_active: true },
			]),
		});
		const now = new Date('2026-05-04T14:00:00.000Z');
		testCard.last_unbind_at = now.toISOString();
		permanentCard.last_unbind_at = now.toISOString();

		const testResult = await new KeycardDB(databaseFor(testCard)).unbindDeviceWithLimit(testCard.keycard_code, now);
		testCard.current_device = 'device-a';
		const testRepeat = await new KeycardDB(databaseFor(testCard)).unbindDeviceWithLimit(testCard.keycard_code, now);
		const permanentResult = await new KeycardDB(databaseFor(permanentCard)).unbindDeviceWithLimit(permanentCard.keycard_code, now);

		expect(testResult.deductedDays).toBe(0);
		expect(testRepeat.deductedDays).toBe(0);
		expect(permanentResult.deductedDays).toBe(0);
	});
});
