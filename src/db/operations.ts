import { and, or, desc, eq, sql, isNull } from 'drizzle-orm';
import { KeycardStatus } from '../types';
import type { DbConnection } from './connection';
import {
	type Keycard,
	keycards,
	type NewKeycard,
	PERMISSION_DURATIONS,
	type PermissionConfig,
	type PermissionDuration,
	type PermissionUpdate,
	type PresetPermissionType,
} from './schema';

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

// 卡密相关数据库操作（Drizzle ORM 版本）
export class KeycardDB {
	constructor(private db: DbConnection) {}

	// 生成10位卡密码；非测试卡的最后两位数字之和为10。
	generateKeycardCode(prefix: '' | 'C' = ''): string {
		const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
		const randomLength = prefix === 'C' ? 10 : 8;
		let result = prefix;
		// 拒绝采样消除取模偏差，不能使用可预测的 Math.random 生成卡密。
		while (result.length < randomLength) {
			for (const value of crypto.getRandomValues(new Uint8Array(16))) {
				if (value < 252) result += chars[value % chars.length];
				if (result.length === randomLength) break;
			}
		}
		if (prefix === '') {
			let value: number;
			do {
				value = crypto.getRandomValues(new Uint8Array(1))[0];
			} while (value >= 252);
			const digit = (value % 9) + 1;
			result += `${digit}${10 - digit}`;
		}
		return result;
	}

	// 检查卡密码是否已存在
	async isKeycardCodeExists(code: string): Promise<boolean> {
		const result = await this.db
			.select({ keycard_code: keycards.keycard_code })
			.from(keycards)
			.where(eq(keycards.keycard_code, code))
			.limit(1);

		return result.length > 0;
	}

	// 生成唯一卡密码（确保不重复）
	async generateUniqueKeycardCode(prefix: '' | 'C' = ''): Promise<string> {
		let code: string;
		let attempts = 0;
		const maxAttempts = 10;

		do {
			code = this.generateKeycardCode(prefix);
			attempts++;
			if (attempts > maxAttempts) {
				throw new Error('Failed to generate unique keycard code');
			}
		} while (await this.isKeycardCodeExists(code));

		return code;
	}

	// 扣分与整批发卡在同一事务中完成，避免部分成功或并发透支。
	async createKeycards(
		permissionConfigs: Array<{ name: number; type: PresetPermissionType }>,
		createdBy: string,
		count: number,
	): Promise<Keycard[]> {
		const prefix = permissionConfigs.some((config) => config.type === 'temporary') ? 'C' : '';
		const codes = new Set<string>();
		while (codes.size < count) {
			codes.add(await this.generateUniqueKeycardCode(prefix));
		}
		const now = new Date();

		// 创建权限配置数组，直接使用传入的数字值
		const permissions: PermissionConfig[] = permissionConfigs.map((config) => ({
			name: config.name, // 直接存储数字映射值
			type: config.type,
			granted_at: null, // 首次验证时设置
			expires_at: null, // 首次验证时根据type计算
			is_active: true, // 默认激活
		}));

		const client = this.db.$client;
		const result = await client
			.prepare(`INSERT INTO keycards (keycard_code, status, created_at, permissions, created_by)
			SELECT value, 'active', ?1, ?2, ?3 FROM json_each(?4) RETURNING *`)
			.bind(now.toISOString(), JSON.stringify(permissions), createdBy, JSON.stringify([...codes]))
			.all<Keycard>();
		return result.results ?? [];
	}

	// 根据代码获取卡密
	async getKeycardByCode(code: string): Promise<Keycard | null> {
		const result = await this.db.select().from(keycards).where(eq(keycards.keycard_code, code)).limit(1);

		return result.length > 0 ? result[0] : null;
	}

	// 根据设备标识获取卡密
	async getKeycardByDevice(deviceFingerprint: string): Promise<Keycard | null> {
		const currentDeviceResult = await this.db.select().from(keycards).where(eq(keycards.current_device, deviceFingerprint)).limit(1);

		if (currentDeviceResult.length > 0) {
			return currentDeviceResult[0];
		}

		const allKeycards = await this.getAllKeycards();

		for (const keycard of allKeycards) {
			const deviceNames = JSON.parse(keycard.bound_devices) || [];
			if (deviceNames.includes(deviceFingerprint)) {
				return keycard;
			}
		}

		return null;
	}

	// 创建设备专属试用卡
	async createTrialKeycard(deviceFingerprint: string): Promise<Keycard> {
		const code = await this.generateUniqueKeycardCode('C');
		const now = new Date();

		const permissions: PermissionConfig[] = [1, 2, 5].map((name) => ({
			name,
			type: 'temporary',
			granted_at: null,
			expires_at: null,
			is_active: true,
		}));

		const newKeycard: NewKeycard = {
			keycard_code: code,
			status: 'active',
			created_at: now.toISOString(),
			first_verified_at: null,
			permissions: JSON.stringify(permissions),
			bound_devices: JSON.stringify([deviceFingerprint]),
			current_device: deviceFingerprint,
			total_logins: 0,
			last_login_at: null,
			notes: '试用卡',
			created_by: null,
		};

		const result = await this.db.insert(keycards).values(newKeycard).returning();

		if (!result || result.length === 0) {
			throw new Error('Failed to create trial keycard');
		}

		return result[0];
	}

	// 删除卡密
	async deleteKeycard(keycardCode: string): Promise<boolean> {
		try {
			const result = await this.db.delete(keycards).where(eq(keycards.keycard_code, keycardCode)).returning();
			return result.length > 0;
		} catch (error) {
			console.error('删除卡密失败:', error);
			return false;
		}
	}

	// 批量删除卡密
	async batchDeleteKeycards(keycardCodes: string[]): Promise<{ successCount: number; failedCodes: string[] }> {
		let successCount = 0;
		const failedCodes: string[] = [];

		for (const code of keycardCodes) {
			try {
				const success = await this.deleteKeycard(code);
				if (success) {
					successCount++;
				} else {
					failedCodes.push(code);
				}
			} catch (error) {
				console.error(`删除卡密 ${code} 失败:`, error);
				failedCodes.push(code);
			}
		}

		return { successCount, failedCodes };
	}

	async deleteExpiredActivatedKeycards(): Promise<number> {
		const now = Date.now();
		const expiredCodes = (await this.getAllKeycards())
			.filter((keycard) => {
				if (!keycard.first_verified_at) return false;

				const permissions = JSON.parse(keycard.permissions) as PermissionConfig[];
				return (
					permissions.length > 0 &&
					permissions.every((permission) => permission.expires_at !== null && Date.parse(permission.expires_at) <= now)
				);
			})
			.map((keycard) => keycard.keycard_code);

		const result = await this.batchDeleteKeycards(expiredCodes);
		return result.successCount;
	}

	// 计算权限过期时间
	calculatePermissionExpiry(permission: PermissionDuration, grantedAt: Date): Date | null {
		const hours = permission.type === 'custom' ? permission.days * 24 : PERMISSION_DURATIONS[permission.type];
		if (hours === null) return null; // 永久权限
		return new Date(grantedAt.getTime() + hours * 60 * 60 * 1000);
	}

	// 首次验证时激活权限
	async activatePermissionsOnFirstVerify(keycardCode: string): Promise<boolean> {
		const keycard = await this.getKeycardByCode(keycardCode);
		if (!keycard || keycard.first_verified_at) return false; // 已经验证过

		const permissions = JSON.parse(keycard.permissions) || [];
		const now = new Date();

		// 为每个权限设置授予时间和过期时间
		const activatedPermissions = permissions.map((permission: PermissionConfig) => ({
			...permission,
			granted_at: now.toISOString(),
			expires_at: this.calculatePermissionExpiry(permission, now)?.toISOString() ?? null,
		}));

		// 更新数据库
		await this.db
			.update(keycards)
			.set({
				first_verified_at: now.toISOString(),
				permissions: JSON.stringify(activatedPermissions),
			})
			.where(and(eq(keycards.keycard_code, keycardCode), isNull(keycards.first_verified_at)));

		return true;
	}

	// 绑定设备到卡密（简化版：只保存设备名称，无数量限制）
	async bindDevice(keycardCode: string, deviceFingerprint: string): Promise<boolean> {
		const keycard = await this.getKeycardByCode(keycardCode);
		if (!keycard) return false;

		const deviceNames = JSON.parse(keycard.bound_devices) || [];

		// 如果设备名称不在历史记录中，添加到列表
		if (!deviceNames.includes(deviceFingerprint)) {
			deviceNames.push(deviceFingerprint);
		}

		// 更新数据库：设置当前活跃设备并更新历史记录
		const result = await this.db
			.update(keycards)
			.set({
				bound_devices: JSON.stringify(deviceNames),
				current_device: deviceFingerprint,
				total_logins: sql`${keycards.total_logins} + 1`,
				last_login_at: new Date().toISOString(),
			})
			.where(and(eq(keycards.keycard_code, keycardCode), or(
				eq(keycards.status, 'admin'),
				and(eq(keycards.status, 'active'), or(eq(keycards.current_device, ''), eq(keycards.current_device, deviceFingerprint))),
			)))
			.returning({ code: keycards.keycard_code });

		return result.length > 0;
	}

	// 解绑设备（清除当前活跃设备）
	async unbindDevice(keycardCode: string, expectedDevice?: string): Promise<boolean> {
		const result = await this.db
			.update(keycards)
			.set({
				current_device: '',
			})
			.where(and(eq(keycards.keycard_code, keycardCode), expectedDevice === undefined ? undefined : eq(keycards.current_device, expectedDevice)))
			.returning({ code: keycards.keycard_code });

		return result.length > 0;
	}

	// 每天6点（UTC+8）重置解绑免费次数；当日首次免费，后续每次扣除一天有效时长。
	async unbindDeviceWithLimit(
		keycardCode: string,
		now = new Date(),
	): Promise<{ success: boolean; message: string; deductedDays?: number }> {
		const resetAt = new Date(now);
		resetAt.setUTCHours(22, 0, 0, 0); // 当日 UTC+8 06:00
		if (now < resetAt) resetAt.setUTCDate(resetAt.getUTCDate() - 1);

		// last_unbind_at 作为并发比较字段，避免两个并发请求都占用当日免费解绑。
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const keycard = await this.getKeycardByCode(keycardCode);
			if (!keycard) return { success: false, message: '卡密不存在' };
			if (!keycard.current_device) return { success: false, message: '当前卡密未绑定设备' };

			const alreadyUnboundToday = Boolean(
				keycard.last_unbind_at && Date.parse(keycard.last_unbind_at) >= resetAt.getTime(),
			);
			let deductedDays = 0;
			let permissions = JSON.parse(keycard.permissions) as PermissionConfig[];
			const isTestKeycard = keycard.keycard_code.startsWith('C') || keycard.notes === '试用卡';
			if (alreadyUnboundToday && !isTestKeycard) {
				const nowMs = now.getTime();
				let charged = false;
				permissions = permissions.map((permission) => {
					const expiry = permission.expires_at ? Date.parse(permission.expires_at) : Number.NaN;
					if (!permission.is_active || !Number.isFinite(expiry) || expiry <= nowMs) return permission;
					charged = true;
					return { ...permission, expires_at: new Date(expiry - 24 * 60 * 60 * 1000).toISOString() };
				});
				if (charged) deductedDays = 1;
			}

			const conditions = [
				eq(keycards.keycard_code, keycardCode),
				eq(keycards.current_device, keycard.current_device),
				keycard.last_unbind_at === null
					? isNull(keycards.last_unbind_at)
					: eq(keycards.last_unbind_at, keycard.last_unbind_at),
			];
			const updated = await this.db
				.update(keycards)
				.set({
					current_device: '',
					last_unbind_at: now.toISOString(),
					...(deductedDays ? { permissions: JSON.stringify(permissions) } : {}),
				})
				.where(and(...conditions))
				.returning({ keycard_code: keycards.keycard_code });

			if (updated.length > 0) {
				return {
					success: true,
					message: deductedDays ? '设备解绑成功，已扣除一天卡密时长' : '设备解绑成功，本次未扣除卡密时长',
					deductedDays,
				};
			}
		}

		return { success: false, message: '解绑请求冲突，请重试' };
	}

	// 更新卡密状态
	async updateKeycardStatus(keycardCode: string, status: KeycardStatus): Promise<void> {
		await this.db.update(keycards).set({ status }).where(eq(keycards.keycard_code, keycardCode));
	}

	// 更新卡密权限 - 新的权限系统
	async updateKeycardPermissions(keycardCode: string, permissionConfigs: PermissionConfig[]): Promise<boolean> {
		await this.db
			.update(keycards)
			.set({ permissions: JSON.stringify(permissionConfigs) })
			.where(eq(keycards.keycard_code, keycardCode));
		return true;
	}

	// 管理员统一更新接口：直接接收数字映射值
	async adminUpdateKeycard(
		keycard: Keycard,
		updates: {
			keycard_code?: string;
			status?: KeycardStatus;
			permissions?: PermissionUpdate[];
			notes?: string;
		},
	): Promise<boolean> {
		const updateData: any = {};

		// 更新状态
		if (updates.status) {
			updateData.status = updates.status;
		}

		// 更新权限
		if (updates.permissions) {
			const existingPermissions: PermissionConfig[] = JSON.parse(keycard.permissions) || [];
			const now = new Date();
			const newPermissions: PermissionConfig[] = [];

			for (const permUpdate of updates.permissions) {
				const existing = existingPermissions.find((p) => p.name === permUpdate.name);
				const grantedAt = existing ? existing.granted_at : now.toISOString();
				const state = { name: permUpdate.name, is_active: permUpdate.is_active, granted_at: grantedAt };

				if ('remaining_days' in permUpdate) {
					const remainingDays = permUpdate.remaining_days;
					if (remainingDays === null) {
						// 输入框按整天显示，未改动时保留精确到期时间。
						if (!existing) return false;
						if (existing.type === 'custom') {
							newPermissions.push({ ...existing, ...state });
							continue;
						}
						if (!existing.expires_at) return false;
						const days = Math.max(1, Math.ceil((Date.parse(existing.expires_at) - now.getTime()) / MILLISECONDS_PER_DAY));
						newPermissions.push({ ...state, type: 'custom', days, expires_at: existing.expires_at });
					} else {
						newPermissions.push({
							...state,
							type: 'custom',
							days: remainingDays,
							expires_at: grantedAt ? new Date(now.getTime() + remainingDays * MILLISECONDS_PER_DAY).toISOString() : null,
						});
					}
					continue;
				}

				const duration: PermissionDuration = permUpdate.type === 'custom'
					? { type: permUpdate.type, days: permUpdate.days }
					: { type: permUpdate.type };
				const durationChanged = existing?.type !== duration.type ||
					(duration.type === 'custom' && existing?.type === 'custom' && existing.days !== duration.days);
				newPermissions.push({
					...state,
					...duration,
					expires_at: grantedAt && durationChanged
						? this.calculatePermissionExpiry(duration, new Date(grantedAt))?.toISOString() ?? null
						: existing?.expires_at ?? null,
				});
			}

			updateData.permissions = JSON.stringify(newPermissions);
		}
		if (updates.keycard_code) {
			updateData.keycard_code = updates.keycard_code;
		}

		// 更新备注
		if (updates.notes !== undefined) {
			updateData.notes = updates.notes || null;
		}

		await this.db.update(keycards).set(updateData).where(eq(keycards.keycard_code, keycard.keycard_code));
		return true;
	}

	// 检查卡密是否有过期的权限
	hasExpiredPermissions(keycard: Keycard): boolean {
		const permissions = JSON.parse(keycard.permissions) || [];
		const now = new Date();

		return permissions.some((permission: PermissionConfig) => permission.expires_at && new Date(permission.expires_at) < now);
	}

	// 获取卡密的有效权限
	getActivePermissions(keycard: Keycard): PermissionConfig[] {
		const permissions = JSON.parse(keycard.permissions) || [];
		const now = new Date();

		return permissions.filter(
			(permission: PermissionConfig) => permission.is_active && (!permission.expires_at || new Date(permission.expires_at) > now),
		);
	}

	// 获取所有卡密（
	async getAllKeycards(): Promise<Keycard[]> {
		return await this.db.select().from(keycards).orderBy(desc(keycards.created_at));
	}

	// 按创建者获取卡密
	async getKeycardsByCreator(creatorCode: string): Promise<Keycard[]> {
		return await this.db.select().from(keycards).where(eq(keycards.created_by, creatorCode)).orderBy(desc(keycards.created_at));
	}

	// 批量更新过期权限状态
	async updateExpiredPermissions(): Promise<number> {
		const allKeycards = await this.getAllKeycards(); // 获取所有卡密
		let updatedCount = 0;

		for (const keycard of allKeycards) {
			const permissions = JSON.parse(keycard.permissions) || [];
			const now = new Date();
			let hasChanges = false;

			const updatedPermissions = permissions.map((permission: PermissionConfig) => {
				if (permission.expires_at && new Date(permission.expires_at) < now && permission.is_active) {
					hasChanges = true;
					return { ...permission, is_active: false };
				}
				return permission;
			});

			if (hasChanges) {
				await this.updateKeycardPermissions(keycard.keycard_code, updatedPermissions);
				updatedCount++;
			}
		}

		return updatedCount;
	}

}
