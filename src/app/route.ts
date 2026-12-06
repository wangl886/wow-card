import { successResponse } from '@/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET() {
  return successResponse({});
}
