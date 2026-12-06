import { and, or, desc, eq, sql, isNull } from 'drizzle-orm';
import { KeycardStatus } from '../types';
import type { DbConnection } from './connection';
import {
	type Keycard,
	keycards,
	type NewKeycard,
	PERMISSION_DURATIONS,
	type PermissionConfig,
	type PermissionType as SchemaPermissionType,
} from './schema';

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
		permissionConfigs: Array<{ name: number; type: SchemaPermissionType }>,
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
	calculatePermissionExpiry(type: SchemaPermissionType, grantedAt: Date): Date | null {
		const duration = PERMISSION_DURATIONS[type];
		if (duration === null) return null; // 永久权限
		return new Date(grantedAt.getTime() + duration * 60 * 60 * 1000);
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
			expires_at: this.calculatePermissionExpiry(permission.type, now)?.toISOString() || null,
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

	// 解绑设备（带每日限制，每天6点重置）
	async unbindDeviceWithLimit(keycardCode: string): Promise<{ success: boolean; message: string }> {
		const keycard = await this.getKeycardByCode(keycardCode);
		if (!keycard) {
			return { success: false, message: '卡密不存在' };
		}

		// 检查今日是否已经解绑过（每天6点重置）
		if (keycard.last_unbind_at) {
			const lastUnbind = new Date(keycard.last_unbind_at);
			const now = new Date();

			// 计算今天的重置时间点（6:00 UTC+8）
			const resetHour = 6;
			const todayReset = new Date(now);
			todayReset.setUTCHours(resetHour - 8, 0, 0, 0); // UTC+8 的 6:00 = UTC 的 22:00（前一天）

			// 如果当前时间在今天6点之前，重置点是昨天6点
			if (now < todayReset) {
				todayReset.setDate(todayReset.getDate() - 1);
			}

			if (lastUnbind >= todayReset) {
				return { success: false, message: '每天只能解绑一次设备，每天6点重置' };
			}
		}

		// 执行解绑
		await this.db
			.update(keycards)
			.set({
				current_device: '',
				last_unbind_at: new Date().toISOString(),
			})
			.where(eq(keycards.keycard_code, keycardCode));

		return { success: true, message: '设备解绑成功' };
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
		keycardCode: string,
		updates: {
			keycard_code?: string;
			status?: KeycardStatus;
			permissions?: Array<{ name: number; type: SchemaPermissionType; is_active: boolean }>;
			notes?: string;
		},
	): Promise<boolean> {
		const keycard = await this.getKeycardByCode(keycardCode);
		if (!keycard) return false;

		const updateData: any = {};

		// 更新状态
		if (updates.status) {
			updateData.status = updates.status;
		}

		// 更新权限
		if (updates.permissions) {
			const existingPermissions = JSON.parse(keycard.permissions) || [];

			const newPermissions = updates.permissions.map((permUpdate) => {
				const existing = existingPermissions.find((p: PermissionConfig) => p.name === permUpdate.name);

				if (existing) {
					// 更新现有权限
					return {
						...existing,
						type: permUpdate.type,
						is_active: permUpdate.is_active,
						// 如果权限类型改变，重新计算过期时间
						expires_at:
							existing.type !== permUpdate.type && existing.granted_at
								? this.calculatePermissionExpiry(permUpdate.type, new Date(existing.granted_at))?.toISOString() || null
								: existing.expires_at,
					};
				} else {
					// 新增权限
					const now = new Date();
					return {
						name: permUpdate.name, // 直接存储数字映射值
						type: permUpdate.type,
						granted_at: now.toISOString(), // 使用当前时间
						expires_at: this.calculatePermissionExpiry(permUpdate.type, now)?.toISOString() || null,
						is_active: permUpdate.is_active,
					};
				}
			});

			updateData.permissions = JSON.stringify(newPermissions);
		}
		if (updates.keycard_code) {
			updateData.keycard_code = updates.keycard_code;
		}

		// 更新备注
		if (updates.notes !== undefined) {
			updateData.notes = updates.notes || null;
		}

		await this.db.update(keycards).set(updateData).where(eq(keycards.keycard_code, keycardCode));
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
