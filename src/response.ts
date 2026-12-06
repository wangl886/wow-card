// 简化的API响应工具函数

import { ApiResponse } from './types';

// 通用CORS头部
const CORS_HEADERS = {
	'Content-Type': 'application/json',
	'Cache-Control': 'no-store',
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

// 成功响应
export function successResponse<T>(data: T, message?: string): Response {
	const response: ApiResponse<T> = {
		success: true,
		data,
		message,
	};

	return new Response(JSON.stringify(response), {
		status: 200,
		headers: CORS_HEADERS,
	});
}

// 错误响应
export function errorResponse(error: string, status = 400): Response {
	const response: ApiResponse = {
		success: false,
		error,
	};

	return new Response(JSON.stringify(response), {
		status,
		headers: CORS_HEADERS,
	});
}

// CORS预检响应
export function corsResponse(): Response {
	return new Response(null, {
		status: 204,
		headers: {
			...CORS_HEADERS,
			'Access-Control-Max-Age': '86400',
		},
	});
}

// 解析JSON请求体
export async function parseJsonBody<T>(request: Request): Promise<T> {
	try {
		const body = await request.json();
		return body as T;
	} catch (error) {
		throw new Error('请求数据格式错误');
	}
}

// 提取路径参数
export function extractPathParams(url: string, pattern: string): Record<string, string> {
	const urlParts = url.split('/');
	const patternParts = pattern.split('/');
	const params: Record<string, string> = {};

	for (let i = 0; i < patternParts.length; i++) {
		const part = patternParts[i];
		if (part.startsWith(':')) {
			const paramName = part.substring(1);
			params[paramName] = urlParts[i] || '';
		}
	}

	return params;
}
