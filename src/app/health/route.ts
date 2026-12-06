import { successResponse } from '@/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET() {
  return successResponse({ status: '系统运行正常', timestamp: new Date().toISOString() });
}
