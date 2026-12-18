/**
 * 卡密管理系统 API
 * Next.js route handlers dispatch into the existing versioned API contract.
 */

import type { Env } from './types';
import { successResponse, errorResponse, corsResponse, parseJsonBody, extractPathParams } from './response';
import { createDatabaseFactory } from './db/factory';
import CryptoJS from 'crypto-js';
import { signRuntimeToken, validRuntimeRequest } from './runtime-token';
import { MAX_CUSTOM_PERMISSION_DAYS, permissionTypes } from './db/schema';
import { createRuntimeEnv } from './server/env';

const iv = 'DGJyHRmFAc6BG4zxdW2cb9TJPjt977jT';
const key = CryptoJS.enc.Utf8.parse('GddZ7e8Ed5D2rWEPCeRrmKDdTA0Kmmhs');

export function canGenerateKeycards(status: string): boolean {
	return status === 'admin';
}

const REQUIRED_GENERATE_KEY = 'wow2026';
const TEMPORARY_KEYCARD_CREATOR = 'ZXCC123455';

export function isValidGenerateKey(value: unknown): value is string {
	return value === REQUIRED_GENERATE_KEY;
}

export function isTemporaryKeycardCreator(creatorCode: unknown): creatorCode is string {
	return creatorCode === TEMPORARY_KEYCARD_CREATOR;
}

const encrypt = (word: string, iv1: string) => {
	const iv = CryptoJS.enc.Utf8.parse(iv1);

	let encrypted: any = '';
	if (typeof word == 'string') {
		const srcs = CryptoJS.enc.Utf8.parse(word);
		encrypted = CryptoJS.AES.encrypt(srcs, key, {
			iv: iv,
			mode: CryptoJS.mode.CBC,
			padding: CryptoJS.pad.Pkcs7,
		});
	} else if (typeof word == 'object') {
		//对象格式的转成json字符串
		const data = JSON.stringify(word);
		const srcs = CryptoJS.enc.Utf8.parse(data);
		encrypted = CryptoJS.AES.encrypt(srcs, key, {
			iv: iv,
			mode: CryptoJS.mode.CBC,
			padding: CryptoJS.pad.Pkcs7,
		});
	}
	return encrypted.ciphertext.toString();
};

// 辅助函数：获取数据库实例
function getDatabase(env: Env) {
	const factory = createDatabaseFactory(env.DB);
	return {
		keycardDB: factory.getKeycardDB(),
	};
}

// 路由处理器类型
type RouteHandler = (request: Request, env: Env, params: Record<string, string>) => Promise<Response>;

// 路由定义
interface Route {
	method: string;
	pattern: string;
	handler: RouteHandler;
}

// 路由匹配器
class Router {
	private routes: Route[] = [];

	add(method: string, pattern: string, handler: RouteHandler) {
		this.routes.push({ method, pattern, handler });
	}

	async handle(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		const method = request.method;
		const pathname = url.pathname;

		// 处理 CORS 预检请求
		if (method === 'OPTIONS') {
			return corsResponse();
		}

		// 管理入口必须在服务端鉴权，前端隐藏按钮不能保护卡密和权限。
		if (pathname.startsWith('/api/v1/admin/') && pathname !== '/api/v1/admin/login') {
			const operator = await authenticatedKeycard(request, env);
			if (!operator || operator.status !== 'admin') return errorResponse('需要管理员身份', 403);
		}
		if (pathname === '/api/v1/keycards/created-by') {
			const operator = await authenticatedKeycard(request, env);
			if (!operator || (operator.status !== 'admin' && operator.keycard_code !== url.searchParams.get('creator_keycard_code'))) {
				return errorResponse('无权查看这些卡密', 403);
			}
		}

		// 查找匹配的路由
		for (const route of this.routes) {
			if (route.method === method && this.matchPattern(pathname, route.pattern)) {
				try {
					const params = extractPathParams(pathname, route.pattern);
					return await route.handler(request, env, params);
				} catch (error) {
					logRouteFailure(request, route.pattern, error);
					return errorResponse('服务器内部错误', 500);
				}
			}
		}

		return errorResponse('接口不存在', 404);
	}

	private matchPattern(pathname: string, pattern: string): boolean {
		const pathParts = pathname.split('/').filter((p) => p);
		const patternParts = pattern.split('/').filter((p) => p);

		if (pathParts.length !== patternParts.length) {
			return false;
		}

		for (let i = 0; i < patternParts.length; i++) {
			const patternPart = patternParts[i];
			const pathPart = pathParts[i];

			if (!patternPart.startsWith(':') && patternPart !== pathPart) {
				return false;
			}
		}

		return true;
	}
}

// 创建路由器实例
const router = new Router();

function logRouteFailure(request: Request, route: string, error: unknown, phase = 'handler') {
	console.error(JSON.stringify({
		event: 'route_failure',
		route,
		phase,
		method: request.method,
		cfRay: request.headers.get('cf-ray'),
		errorType: error instanceof Error ? error.name : typeof error,
	}));
}

async function authenticatedKeycard(request: Request, env: Env) {
	const authorization = request.headers.get('Authorization') ?? '';
	if (!/^Bearer [A-Z0-9]{10}$/.test(authorization)) return null;
	const { keycardDB } = getDatabase(env);
	const keycard = await keycardDB.getKeycardByCode(authorization.slice(7));
	return keycard && ['active', 'admin'].includes(keycard.status) ? keycard : null;
}
router.add('GET', '/', async () => {
	return successResponse({});
});
// 健康检查路由
router.add('GET', '/health', async () => {
	return successResponse({
		status: '系统运行正常',
		timestamp: new Date().toISOString(),
	});
});

// 卡密生成路由
router.add('POST', '/api/v1/keycards/generate', async (request: Request, env: Env) => {
	try {
		const body = await parseJsonBody(request);
		const { permissions, creator_keycard_code, count = 1, generate_key } = body as any;

		if (!isValidGenerateKey(generate_key)) {
			return errorResponse('生成密钥无效', 400);
		}

		if (!Number.isInteger(count) || count < 1 || count > 100) {
			return errorResponse('生成数量必须为 1 到 100 的整数', 400);
		}

		// 验证输入参数：permissions应该是数组，每个元素包含name和type
		if (!Array.isArray(permissions) || permissions.length === 0) {
			return errorResponse('权限配置不能为空，必须是包含name和type的数组', 400);
		}
		if (permissions.some((config) => !config || !Number.isInteger(config.name) || config.name < 0 || config.name > 5 ||
			!permissionTypes.includes(config.type)) || new Set(permissions.map((config) => config.name)).size !== permissions.length) {
			return errorResponse('权限配置无效或包含重复权限', 400);
		}

		// 验证生成者卡密代码
		if (!creator_keycard_code) {
			return errorResponse('生成者卡密代码不能为空', 400);
		}

		const requestsTemporary = permissions.some((config) => config.type === 'temporary');
		if (requestsTemporary && !isTemporaryKeycardCreator(creator_keycard_code)) {
			return errorResponse('无权创建测试卡', 403);
		}

		const { keycardDB } = getDatabase(env);

		// 测试卡需要服务端确认实际登录的管理员就是允许的创建者，不能只信任请求体里的创建者代码。
		const creator = requestsTemporary
			? await authenticatedKeycard(request, env)
			: await keycardDB.getKeycardByCode(creator_keycard_code);
		if (!creator) {
			return errorResponse(requestsTemporary ? '无权创建测试卡' : '生成者卡密不存在', requestsTemporary ? 403 : 404);
		}
		if (requestsTemporary && creator.keycard_code !== creator_keycard_code) {
			return errorResponse('无权创建测试卡', 403);
		}

		if (!canGenerateKeycards(creator.status)) {
			return errorResponse('只有管理员账号可以生成卡密', 403);
		}
		const keycards = await keycardDB.createKeycards(permissions, creator_keycard_code, count);
		if (keycards.length === 0) {
			return errorResponse('卡密生成失败，请刷新后重试', 500);
		}
		const keycard = keycards[0];

		return successResponse({
			message: '卡密生成成功',
			data: {
				code: keycard.keycard_code,
				created_at: keycard.created_at,
				created_by: keycard.created_by,
				codes: keycards.map((card) => card.keycard_code),
				count: keycards.length,
			},
		});
	} catch (error) {
		console.error('生成卡密失败:', error);
		return errorResponse('卡密生成失败', 500);
	}
});

// 试用卡创建路由
router.add('POST', '/api/v1/keycards/trial', async (request: Request, env: Env) => {
	try {
		const body = await parseJsonBody(request);
		const { device } = body as any;
		const deviceId = typeof device === 'string' ? device.trim() : '';
		const operator = await authenticatedKeycard(request, env);

		if (!operator || !isTemporaryKeycardCreator(operator.keycard_code)) {
			return errorResponse('无权创建测试卡', 403);
		}

		const { keycardDB } = getDatabase(env);

		// 检查当前设备是否已经领取过试用卡
		const existingKeycard = await keycardDB.getKeycardByDevice(deviceId);
		if (existingKeycard) {
			return errorResponse('当前设备已领取过试用卡', 409);
		}

		const keycard = await keycardDB.createTrialKeycard(deviceId);

		return successResponse({
			message: '试用卡创建成功',
			data: {
				code: keycard.keycard_code,
				created_at: keycard.created_at,
			},
		});
	} catch (error) {
		console.error('创建试用卡失败:', error);
		return errorResponse('创建试用卡失败', 500);
	}
});

// 卡密验证路由
router.add('POST', '/api/v1/keycards/:code/verify', async (request: Request, env: Env, params: Record<string, string>) => {
	let phase = 'parse_body';
	try {
		const { code } = params;
		let body: any;
		try {
			body = await parseJsonBody(request);
		} catch (error) {
			logRouteFailure(request, 'POST /api/v1/keycards/:code/verify', error, phase);
			return errorResponse('请求数据格式错误', 400);
		}
		const { device, challenge } = (body ?? {}) as any;
		phase = 'validate_request';
		// 无 challenge 的旧客户端保留原响应；新客户端必须使用签名协议，不能降级。
		const signedRuntime = challenge !== undefined;
		if (!/^[A-Z0-9]{10}$/.test(code) || typeof device !== 'string' || !device || device.length > 256 || device !== device.trim() ||
			(signedRuntime && !validRuntimeRequest(code, device, challenge))) {
			return errorResponse('授权请求格式错误', 400);
		}
		if (signedRuntime && !env.RUNTIME_SIGNING_PRIVATE_KEY) return errorResponse('运行授权服务尚未配置', 503);

		phase = 'load_keycard';
		const { keycardDB } = getDatabase(env);

		// 获取卡密信息
		let keycard = await keycardDB.getKeycardByCode(code);
		if (!keycard) {
			return errorResponse('卡密不存在', 404);
		}

		// 检查卡密状态
		if (keycard.status === 'disabled') {
			return errorResponse('卡密已被禁用', 403);
		} else if (keycard.status === 'expired') {
			return errorResponse('卡密已过期', 403);
		}
		if (keycard.status !== 'admin' && keycard.current_device && keycard.current_device !== device) {
			return errorResponse('卡密已绑定到其他设备', 403);
		}

		// 首次验证时激活权限
		if (!keycard.first_verified_at) {
			phase = 'activate_permissions';
			await keycardDB.activatePermissionsOnFirstVerify(keycard.keycard_code);
			keycard = await keycardDB.getKeycardByCode(code);
			if (!keycard) return errorResponse('获取卡密信息失败', 500);
		}

		// 检查是否有过期的权限
		if (keycardDB.hasExpiredPermissions(keycard)) {
			phase = 'refresh_permissions';
			// 更新过期权限状态
			await keycardDB.updateExpiredPermissions();
		}

		// 获取有效权限
		const activePermissions = keycardDB.getActivePermissions(keycard);
		if (activePermissions.length === 0) {
			return errorResponse('卡密已过期', 403);
		}

		// 绑定设备
		phase = 'bind_device';
		const bindSuccess = await keycardDB.bindDevice(keycard.keycard_code, device);
		if (!bindSuccess) {
			return errorResponse('设备绑定失败，卡密可能已绑定其他设备', 403);
		}

		// 获取更新后的卡密信息
		phase = 'reload_keycard';
		const updatedKeycard = await keycardDB.getKeycardByCode(code);
		if (!updatedKeycard) {
			return errorResponse('获取卡密信息失败', 500);
		}
		phase = 'sign_runtime_token';
		const runtimeToken = signedRuntime
			? await signRuntimeToken(env.RUNTIME_SIGNING_PRIVATE_KEY!, code, device, challenge, keycardDB.getActivePermissions(updatedKeycard))
			: undefined;

		// 返回验证结果
		return successResponse({
			message: '卡密验证成功',
			data: {
				runtimeToken,
				status: updatedKeycard.status,
				key1: updatedKeycard.keycard_code,
				key2: encrypt(`${updatedKeycard.keycard_code}81232123`, iv),
				key3: new Date().getTime(),
				key4: new Date().getTime() * 2874987492374092,
				key5: new Date().getTime() * 12798173821 /** 垃圾代码 */,
				key6: new Date().getTime() * 34958978924914 /** 垃圾代码 */,
				key7: new Date().getTime() * 983598279824 /** 垃圾代码 */,
				key8: new Date().getTime() * 238494234 /** 垃圾代码 */,
				keyType: activePermissions.map((v) => v.name * 37345 + 347583453),
				permissions: activePermissions,
				keyDevice: encrypt(`${updatedKeycard.keycard_code}${device}`, iv),
				keyEnc: new Date().getTime() * 129837123 /** 垃圾代码 */,
				device: new Date().getTime() * 2834293 /** 垃圾代码 */,
			},
		});
	} catch (error) {
		logRouteFailure(request, 'POST /api/v1/keycards/:code/verify', error, phase);
		return errorResponse('验证卡密失败', 500);
	}
});

// 心跳只检查已有绑定，不激活卡密、不重新绑定、不增加登录次数。
router.add('POST', '/api/v1/keycards/:code/runtime', async (request, env, { code }) => {
	const { device, challenge } = (await parseJsonBody(request) ?? {}) as any;
	if (!validRuntimeRequest(code, device, challenge)) return errorResponse('授权请求格式错误', 400);
	if (!env.RUNTIME_SIGNING_PRIVATE_KEY) return errorResponse('运行授权服务尚未配置', 503);
	const { keycardDB } = getDatabase(env);
	const keycard = await keycardDB.getKeycardByCode(code);
	if (!keycard || !['active', 'admin'].includes(keycard.status) || !keycard.first_verified_at ||
		(keycard.status !== 'admin' && keycard.current_device !== device)) {
		return errorResponse('运行授权已失效，请重新登录', 403);
	}
	const permissions = keycardDB.getActivePermissions(keycard);
	if (!permissions.length) return errorResponse('卡密已过期', 403);
	const runtimeToken = await signRuntimeToken(env.RUNTIME_SIGNING_PRIVATE_KEY, code, device, challenge, permissions);
	return successResponse({ runtimeToken });
});

// 退出登录
router.add('POST', '/api/v1/keycards/:code/logout', async (request: Request, env: Env, params: Record<string, string>) => {
	try {
		const { code } = params;
		const body = await parseJsonBody(request);
		const { device } = body as any;
		const operator = await authenticatedKeycard(request, env);
		const isAdmin = operator?.status === 'admin';
		if (!/^[A-Z0-9]{10}$/.test(code) || (!isAdmin && (typeof device !== 'string' || !device || device.length > 256))) {
			return errorResponse('退出请求格式错误', 400);
		}

		const { keycardDB } = getDatabase(env);

		// 获取卡密信息
		const keycard = await keycardDB.getKeycardByCode(code);
		if (!keycard) {
			return errorResponse('卡密不存在', 404);
		}
		if (!isAdmin && keycard.current_device !== device) return errorResponse('设备不匹配', 403);

		// 执行解绑操作
		const unbindSuccess = await keycardDB.unbindDevice(keycard.keycard_code, isAdmin ? undefined : device);

		if (!unbindSuccess) {
			return errorResponse('设备解绑失败', 500);
		}
		// 获取更新后的卡密信息
		const updatedKeycard = await keycardDB.getKeycardByCode(code);
		if (!updatedKeycard) {
			return errorResponse('获取卡密信息失败', 500);
		}

		return successResponse({
			message: '设备解绑成功',
			data: {
				code: updatedKeycard.keycard_code,
			},
		});
	} catch (error) {
		console.error('解绑设备失败:', error);
		return errorResponse('设备解绑失败', 500);
	}
});

// 解绑设备（每天限制一次，6点重置）
router.add('POST', '/api/v1/keycards/:code/unbind', async (request: Request, env: Env, params: Record<string, string>) => {
	try {
		const { code } = params;
		const body = await parseJsonBody(request);
		const { device } = body as any;

		const { keycardDB } = getDatabase(env);

		// 获取卡密信息
		const keycard = await keycardDB.getKeycardByCode(code);
		if (!keycard) {
			return errorResponse('卡密不存在', 404);
		}

		// 检查卡密状态
		if (keycard.status === 'disabled') {
			return errorResponse('卡密已被禁用', 403);
		}

		// 管理员不受限制，直接解绑
		if (keycard.status === 'admin') {
			const unbindSuccess = await keycardDB.unbindDevice(keycard.keycard_code);
			if (!unbindSuccess) {
				return errorResponse('设备解绑失败', 500);
			}
			return successResponse({
				message: '设备解绑成功',
				data: { code: keycard.keycard_code },
			});
		}

		// 登录页自助解绑按卡密解除当前绑定，允许新设备解除旧设备；每日首次免费，后续每次扣一天时长。
		if (typeof device !== 'string' || !device || device.length > 256) {
			return errorResponse('设备码无效', 400);
		}

		const result = await keycardDB.unbindDeviceWithLimit(keycard.keycard_code);
		if (!result.success) {
			return errorResponse(result.message, result.message === '卡密不存在' ? 404 : 409);
		}

		return successResponse({
			code: keycard.keycard_code,
			deductedDays: result.deductedDays ?? 0,
		});
	} catch (error) {
		console.error('解绑设备失败:', error);
		return errorResponse('设备解绑失败', 500);
	}
});

// 管理员 - 获取所有卡密列表
router.add('GET', '/api/v1/admin/keycards', async (request: Request, env: Env) => {
	try {
		const { keycardDB } = getDatabase(env);
		// 获取卡密列表
		const keycards = await keycardDB.getAllKeycards();

		// 格式化卡密详情
		const keycardDetails = keycards.map((keycard) => {
			const permissions = JSON.parse(keycard.permissions) || [];
			const boundDevices = JSON.parse(keycard.bound_devices) || [];

			return {
				code: keycard.keycard_code,
				status: keycard.status,
				first_verified_at: keycard.first_verified_at,
				permissions: permissions,
				current_device: keycard.current_device,
				total_devices_count: boundDevices.length,
				device_list: boundDevices,
				total_logins: keycard.total_logins,
				last_login_at: keycard.last_login_at,
				notes: keycard.notes || '', // 添加备注字段
				created_by: keycard.created_by || '', // 创建者卡密
			};
		});

		return successResponse({
			message: '获取卡密列表成功',
			data: keycardDetails,
		});
	} catch (error) {
		console.error('获取卡密列表失败:', error);
		return errorResponse('获取卡密列表失败', 500);
	}
});

// 创建者查看自己生成的卡密
router.add('GET', '/api/v1/keycards/created-by', async (request: Request, env: Env) => {
	try {
		const url = new URL(request.url);
		const creatorCode = url.searchParams.get('creator_keycard_code');

		if (!creatorCode) {
			return errorResponse('缺少创建者卡密', 400);
		}

		const { keycardDB } = getDatabase(env);
		const creator = await keycardDB.getKeycardByCode(creatorCode);

		if (!creator) {
			return errorResponse('账号不存在', 404);
		}

		if (!['active', 'admin'].includes(creator.status)) return errorResponse('当前账号无法查看卡密', 403);

		const keycards = await keycardDB.getKeycardsByCreator(creatorCode);

		const keycardDetails = keycards.map((keycard) => {
			const permissions = JSON.parse(keycard.permissions) || [];
			const boundDevices = JSON.parse(keycard.bound_devices) || [];
			return {
				code: keycard.keycard_code,
				status: keycard.status,
				first_verified_at: keycard.first_verified_at,
				permissions: permissions,
				current_device: keycard.current_device,
				total_devices_count: boundDevices.length,
				device_list: boundDevices,
				total_logins: keycard.total_logins,
				last_login_at: keycard.last_login_at,
				notes: keycard.notes || '',
				created_by: keycard.created_by || '',
			};
		});

		return successResponse({
			message: '获取卡密列表成功',
			data: keycardDetails,
		});
	} catch (error) {
		console.error('获取创建的卡密失败:', error);
		return errorResponse('获取卡密列表失败', 500);
	}
});

// 管理员 - 更新卡密
router.add('PUT', '/api/v1/admin/keycards/:code/manage', async (request: Request, env: Env, params: Record<string, string>) => {
	try {
		const { code } = params;
		const body = await parseJsonBody(request);
		const { status, permissions, keycard_code, notes } = body as any;

		// 验证输入参数
		if (status && !['active', 'expired', 'disabled', 'admin'].includes(status)) {
			return errorResponse('无效的卡密状态', 400);
		}
		const permissionOverrides = permissions as Array<Record<string, unknown>> | null | undefined;
		if (permissionOverrides != null) {
			if (!Array.isArray(permissionOverrides) || permissionOverrides.some((permission) => !permission ||
				(permission.type !== 'custom' && !permissionTypes.includes(permission.type as typeof permissionTypes[number])))) {
				return errorResponse('权限配置无效', 400);
			}
			if (permissionOverrides.some((permission) => {
				if (permission.type !== 'custom') return false;
				if ('remaining_days' in permission && permission.remaining_days === null) return false;
				const days: unknown = 'remaining_days' in permission ? permission.remaining_days : permission.days;
				return typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_CUSTOM_PERMISSION_DAYS;
			})) {
				return errorResponse(`自定义天数必须为 1 到 ${MAX_CUSTOM_PERMISSION_DAYS} 的整数`, 400);
			}
		}
		if (permissionOverrides?.some((permission) => permission.type === 'temporary') &&
			!isTemporaryKeycardCreator((await authenticatedKeycard(request, env))?.keycard_code)) {
			return errorResponse('无权创建测试卡', 403);
		}

		const { keycardDB } = getDatabase(env);

		// 检查卡密是否存在
		const keycard = await keycardDB.getKeycardByCode(code);
		if (!keycard) {
			return errorResponse('卡密不存在', 404);
		}

		// 执行统一更新
		const updateSuccess = await keycardDB.adminUpdateKeycard(keycard, { status, permissions, keycard_code, notes });

		if (!updateSuccess) {
			return errorResponse('请填写自定义有效天数', 400);
		}

		// 获取更新后的卡密信息
		const updatedKeycard = await keycardDB.getKeycardByCode(keycard_code || code);
		if (!updatedKeycard) {
			return errorResponse('获取卡密信息失败', 500);
		}

		return successResponse({
			message: '卡密更新成功',
			data: {
				code: updatedKeycard.keycard_code,
				updated_at: new Date().toISOString(),
			},
		});
	} catch (error) {
		console.error('更新卡密失败:', error);
		return errorResponse('更新卡密失败', 500);
	}
});

// 管理员 - 批量删除卡密 (必须在单个删除之前，避免路由冲突)
router.add('DELETE', '/api/v1/admin/keycards/batch', async (request: Request, env: Env) => {
	try {
		const body = await parseJsonBody(request);
		const { codes, operator_keycard_code } = body as { codes: string[]; operator_keycard_code?: string };

		if (!Array.isArray(codes) || codes.length === 0) {
			return errorResponse('请提供要删除的卡密代码列表', 400);
		}

		if (!operator_keycard_code) {
			return errorResponse('缺少操作账号', 400);
		}

		const { keycardDB } = getDatabase(env);

		const operator = await keycardDB.getKeycardByCode(operator_keycard_code);
		if (!operator || operator.status !== 'admin') {
			return errorResponse('只有管理员账号可以删除卡密', 403);
		}

		// 批量删除卡密
		const results = await keycardDB.batchDeleteKeycards(codes);

		return successResponse({
			message: `成功删除 ${results.successCount} 个卡密`,
			data: {
				total_requested: codes.length,
				successful_deletions: results.successCount,
				failed_deletions: results.failedCodes,
				deleted_at: new Date().toISOString(),
			},
		});
	} catch (error) {
		console.error('批量删除卡密失败:', error);
		return errorResponse('批量删除卡密失败', 500);
	}
});

// 管理员 - 清除已激活且全部权限过期的卡密
router.add('DELETE', '/api/v1/admin/keycards/expired', async (request: Request, env: Env) => {
	try {
		const body = await parseJsonBody(request);
		const { operator_keycard_code } = body as { operator_keycard_code?: string };

		if (!operator_keycard_code) {
			return errorResponse('缺少操作账号', 400);
		}

		const { keycardDB } = getDatabase(env);
		const operator = await keycardDB.getKeycardByCode(operator_keycard_code);
		if (!operator || operator.status !== 'admin') {
			return errorResponse('只有管理员可以清除过期卡', 403);
		}

		const deletedCount = await keycardDB.deleteExpiredActivatedKeycards();
		return successResponse({
			message: `已清除 ${deletedCount} 张过期卡`,
			data: { deleted_count: deletedCount, deleted_at: new Date().toISOString() },
		});
	} catch (error) {
		console.error('清除过期卡失败:', error);
		return errorResponse('清除过期卡失败', 500);
	}
});

// 管理员 - 删除卡密
router.add('DELETE', '/api/v1/admin/keycards/:code', async (request: Request, env: Env, params: Record<string, string>) => {
	try {
		const { code } = params;
		const url = new URL(request.url);
		const operatorCode = url.searchParams.get('operator_keycard_code');

		if (!operatorCode) {
			return errorResponse('缺少操作账号', 400);
		}

		const { keycardDB } = getDatabase(env);

		const operator = await keycardDB.getKeycardByCode(operatorCode);
		if (!operator || operator.status !== 'admin') {
			return errorResponse('只有管理员账号可以删除卡密', 403);
		}

		// 检查卡密是否存在
		const keycard = await keycardDB.getKeycardByCode(code);
		if (!keycard) {
			return errorResponse('卡密不存在', 404);
		}

		// 执行删除操作
		const deleteSuccess = await keycardDB.deleteKeycard(code);

		if (!deleteSuccess) {
			return errorResponse('删除卡密失败', 500);
		}

		return successResponse({
			message: '卡密删除成功',
			data: {
				code: code,
				deleted_at: new Date().toISOString(),
			},
		});
	} catch (error) {
		console.error('删除卡密失败:', error);
		return errorResponse('删除卡密失败', 500);
	}
});

// 登录验证路由 - 用于前端多页面架构
router.add('POST', '/api/v1/admin/login', async (request: Request, env: Env) => {
	try {
		const body = await parseJsonBody(request);
		const { keycard_code } = body as any;

		if (!keycard_code) {
			return errorResponse('卡密不能为空', 400);
		}

		const { keycardDB } = getDatabase(env);

		// 获取卡密信息
		const keycard = await keycardDB.getKeycardByCode(keycard_code);
		if (!keycard) {
			return errorResponse('卡密不存在', 404);
		}

		// 检查卡密状态
		if (keycard.status === 'disabled') {
			return errorResponse('卡密已被禁用', 403);
		} else if (keycard.status === 'expired') {
			return errorResponse('卡密已过期', 403);
		}

		// 确定用户权限级别
		const isAdmin = keycard.status === 'admin';

		return successResponse({
			message: '登录验证成功',
			data: {
				keycard_code: keycard.keycard_code,
				status: keycard.status,
				is_admin: isAdmin,
				permissions: isAdmin ? 'all' : 'limited',
			},
		});
	} catch (error) {
		return errorResponse('登录验证失败', 500);
	}
});

export async function handleRequest(request: Request): Promise<Response> {
	return router.handle(request, createRuntimeEnv());
}
