// 全局配置文件，统一管理 Web 端常量

// 所有管理页面共享此请求入口，身份由服务端校验。
function authorizedFetch(input, init = {}) {
	const headers = new Headers(init.headers);
	const login = JSON.parse(localStorage.getItem('wow_login_data') || 'null');
	if (login?.keycard_code) headers.set('Authorization', `Bearer ${login.keycard_code}`);
	return fetch(input, { ...init, headers });
}

// API 配置
const CONFIG = {
	API_BASE_URL: '/api/v1',

	// 功能权限（与后端数字映射保持一致）
	PERMISSIONS: {
		0: { name: '钓鱼', icon: '🎣' },
		1: { name: '泰坦重铸', icon: '🔤' },
		2: { name: '正式服', icon: '🔤' },
		3: { name: '熊猫人之谜', icon: '🔤' },
		4: { name: '经典服', icon: '🔤' },
		5: { name: '无限服', icon: '🔤' },
		// 6: { name: '熊猫人之谜', icon: '🐷' },
	},

	// 卡密时长类型
	PERMISSION_TYPES: {
		temporary: { name: '测试', icon: '⏳' },
		monthly: { name: '月卡', icon: '🈷️' },
		quarterly: { name: '季卡', icon: '🍂' },
		halfyearly: { name: '半年卡', icon: '🌗' },
		yearly: { name: '年卡', icon: '📅' },
		permanent: { name: '永久', icon: '♾️' },
		custom: { name: '自定义', icon: '📅' },
	},

	// 卡密状态
	STATUS_NAMES: {
		active: '激活',
		disabled: '已禁用',
		expired: '已过期',
		admin: '管理员',
	},
};


// 创建者颜色在本页面按需配置，不内置账号卡密。
const PROXYER_COLOR = {};

// 备注和设备名作为文本渲染，不能作为页面 HTML 执行。
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}
