import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

// 权限类型枚举 - 每个权限独立的类型
export const permissionTypes = ['temporary', 'monthly', 'quarterly', 'halfyearly', 'yearly', 'permanent'] as const;
export type PresetPermissionType = (typeof permissionTypes)[number];
export type PermissionDuration = { type: PresetPermissionType } | { type: 'custom'; days: number };
export type PermissionUpdate = (PermissionDuration | { type: 'custom'; remaining_days: number | null }) & {
	name: number;
	is_active: boolean;
};
export const MAX_CUSTOM_PERMISSION_DAYS = 365_000;
export type PermissionType = PermissionDuration['type'];

// 卡密状态枚举
export const keycardStatuses = ['active', 'expired', 'disabled', 'admin'] as const;
export type KeycardStatus = (typeof keycardStatuses)[number];

// 权限配置接口 - 每个权限的独立配置（使用数字映射存储）
export type PermissionConfig = PermissionDuration & {
	name: number; // 权限数字映射
	granted_at: string | null; // 权限授予时间（首次验证时设置）
	expires_at: string | null; // 根据权限时长和授予时间计算
	is_active: boolean; // 权限是否激活
};

// 全新的 Keycards 表定义
export const keycards = sqliteTable('keycards', {
	keycard_code: text('keycard_code').primaryKey(),
	status: text('status').$type<KeycardStatus>().notNull().default('active'),
	created_at: text('created_at').notNull(),
	first_verified_at: text('first_verified_at'), // 首次验证时间，用于计算过期
	permissions: text('permissions').notNull().default('[]'), // JSON数组：PermissionConfig[]
	bound_devices: text('bound_devices').notNull().default('[]'), // JSON数组：设备名称列表
	current_device: text('current_device').notNull().default(''), // 当前活跃设备指纹
	total_logins: integer('total_logins').notNull().default(0),
	last_login_at: text('last_login_at'),
	notes: text('notes'), // 备注字段，可为空
	created_by: text('created_by'), // 卡密生成者（keycard_code）
	last_unbind_at: text('last_unbind_at'), // 最后解绑设备时间
});

// TypeScript 类型定义
export type Keycard = typeof keycards.$inferSelect;
export type NewKeycard = typeof keycards.$inferInsert;

// 扩展的 Keycard 类型，包含解析后的 JSON 字段
export interface KeycardWithParsedFields extends Omit<Keycard, 'permissions' | 'bound_devices'> {
	permissions: PermissionConfig[];
	bound_devices: string[];
}

// 权限持续时间配置
export const PERMISSION_DURATIONS: Record<PresetPermissionType, number | null> = {
	temporary: 12, // 12小时
	monthly: 24 * 30, // 30天
	quarterly: 24 * 90, // 90天
	halfyearly: 24 * 180, // 180天
	yearly: 24 * 365, // 365天
	permanent: null, // 永久
};

