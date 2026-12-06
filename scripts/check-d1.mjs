import fs from 'node:fs';
import path from 'node:path';

loadEnvFile('.env.local');
loadEnvFile('.env');

function loadEnvFile(fileName) {
  const filePath = path.resolve(process.cwd(), fileName);
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]]) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, '$2');
    process.env[match[1]] = value;
  }
}

const required = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_D1_DATABASE_ID', 'CLOUDFLARE_API_TOKEN'];
const missing = required.filter((name) => !process.env[name]);

if (missing.length) {
  console.error(`缺少环境变量: ${missing.join(', ')}`);
  console.error('请先在当前 PowerShell 会话设置 .env.local 中的 D1 连接配置，或通过 $env:... 传入。');
  process.exit(2);
}

const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(process.env.CLOUDFLARE_ACCOUNT_ID)}/d1/database/${encodeURIComponent(process.env.CLOUDFLARE_D1_DATABASE_ID)}/query`;
let response;

try {
  response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ sql: 'SELECT 1 AS ok', params: [] }),
    signal: AbortSignal.timeout(10_000),
  });
} catch (error) {
  console.error(`连接 Cloudflare API 失败: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

let payload;
try {
  payload = await response.json();
} catch {
  console.error(`Cloudflare API 返回非 JSON 响应（HTTP ${response.status}）`);
  process.exit(1);
}

if (!response.ok || payload.success !== true || !Array.isArray(payload.result)) {
  const apiError = payload.errors?.[0]?.message || 'D1 查询失败';
  console.error(`${apiError}（HTTP ${response.status}）`);
  process.exit(1);
}

console.log(`D1 连接成功：${JSON.stringify(payload.result[0]?.results ?? [])}`);
