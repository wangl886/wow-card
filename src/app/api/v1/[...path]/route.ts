import { handleRequest } from '@/index';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const dispatch = (request: Request) => handleRequest(request);

export const GET = dispatch;
export const POST = dispatch;
export const PUT = dispatch;
export const DELETE = dispatch;
export const OPTIONS = dispatch;
