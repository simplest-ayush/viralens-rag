import { NextResponse, type NextRequest } from 'next/server';

const AUTH_COOKIE = 'vl_token';
const AUTH_PAGES = ['/login', '/signup'];

/**
 * Optimistic route guard: only checks that the session cookie exists. The API
 * is the real authority — every request is verified there, and the client
 * signs out + redirects on the first 401.
 */
export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasSession = Boolean(request.cookies.get(AUTH_COOKIE)?.value);
  const isAuthPage = AUTH_PAGES.includes(pathname);

  if (pathname === '/') {
    return NextResponse.redirect(new URL(hasSession ? '/dashboard' : '/login', request.url));
  }
  if (isAuthPage && hasSession) {
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }
  if (!isAuthPage && !hasSession) {
    const url = new URL('/login', request.url);
    if (pathname !== '/dashboard') url.searchParams.set('next', pathname + search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/', '/login', '/signup', '/dashboard/:path*', '/documents/:path*', '/chat/:path*', '/settings/:path*'],
};
