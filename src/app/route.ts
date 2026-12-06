export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return Response.redirect(new URL('/index.html', request.url), 307);
}
