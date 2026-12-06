export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(_request: Request) {
  // Keep redirects on the browser's origin when standalone uses an internal bind address.
  return new Response(null, { status: 307, headers: { Location: '/index.html' } });
}
