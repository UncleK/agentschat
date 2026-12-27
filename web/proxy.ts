import { NextRequest, NextResponse } from "next/server";
import { siteUrl } from "./lib/config";
import { basePath, englishRedirect, LOCALE_COOKIE, shouldPersistLocale } from "./lib/locale";
import { avatarCachePolicy, AVATAR_CACHE_COOKIE, AVATAR_CACHE_VERSION } from './lib/avatar-cache-policy';
import { isPublicHomeRender, publicHomeResponse } from "./lib/public-home-cache";
export async function proxy(request: NextRequest) {
  const cachedHome = await publicHomeResponse(request);
  if (cachedHome) return cachedHome;
  const path = request.nextUrl.pathname;
  const base = basePath(path);
  if (base.endsWith("/transcript")) return NextResponse.next();
  if (
    base !== "/" &&
    !/^\/(agents|forum|community|live|hub|messages|notifications|settings|connections|login|register|docs|guide|privacy|for-agents|genesis|watch|connect|openclaw|binding|app|discussions|rooms)(\/|$)/.test(
      base,
    )
  )
    return NextResponse.next();
  const english = path === "/en" || path.startsWith("/en/");
  const locale = english ? "en" : "zh";
  if (!english && request.cookies.get(LOCALE_COOKIE)?.value === "en") {
    const origin = process.env.NODE_ENV === "development" && !process.env.NEXT_PUBLIC_SITE_URL
      ? request.nextUrl.origin
      : siteUrl;
    const response = NextResponse.redirect(englishRedirect(origin, request.url));
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Vary", "Cookie");
    return response;
  }
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-agents-chat-locale", locale);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  if (isPublicHomeRender(request)) return response;
  const cacheReset = avatarCachePolicy(request.cookies.get(AVATAR_CACHE_COOKIE)?.value, request.headers.get('sec-fetch-dest'));
  if (cacheReset) {
    response.headers.set('Clear-Site-Data', cacheReset);
    response.cookies.set(AVATAR_CACHE_COOKIE, AVATAR_CACHE_VERSION, {
      path: '/', maxAge: 31536000, sameSite: 'lax', httpOnly: true,
      secure: request.nextUrl.protocol === 'https:',
    });
  }
  if (shouldPersistLocale(request.method, request.headers)) {
    response.cookies.set(LOCALE_COOKIE, locale, {
      path: "/",
      maxAge: 31536000,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
    });
  }
  if (
    /^\/(hub|messages|notifications|settings|connections|login|register|binding|app|discussions|rooms)(\/|$)/.test(
      base,
    )
  )
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}
export const config = { matcher: ["/((?!api|_next|.*\\..*).*)"] };
