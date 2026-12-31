import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { locales, defaultLocale, type Locale } from "@/lib/i18n/config";
import {
  refreshSession,
  checkSessionTokenStatus,
  getUserSessionByToken,
  getUserSessionByRefreshToken,
} from "@/lib/session";
import { getSecureCookieOptions } from "@/utils/cookie.server";
import type { SessionData } from "@/types/session.types";
import {
  COOKIE_REFRESH_TOKEN_NAME,
  COOKIE_SESSION_TOKEN_NAME,
} from "./constants/session.constants";

const API_PREFIX = "/api";
const PROTECTED_ROUTES = ["/profile"];
const AUTH_SESSION_CHECK_ROUTES = ["/profile", "/signin", "/signup", "/consent"];
const NON_ROTATING_METHODS = new Set(["OPTIONS", "HEAD"]);
const DEAD_REFRESH_ERRORS = new Set([
  "invalid_grant",
  "session_revoked",
  "session_expired",
  "invalid_token_format",
]);

type AuthState =
  | { status: "anonymous" }
  | { status: "valid" }
  | { status: "transient_error" }
  | { status: "dead" }
  | { status: "rotated"; data: SessionData };

const matchesPrefix = (pathname: string, prefix: string) =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

const secondsUntil = (date: Date) =>
  Math.max(1, Math.floor((date.getTime() - Date.now()) / 1000));

const isPrefetch = (request: NextRequest) =>
  request.headers.has("next-router-prefetch") ||
  request.headers.get("purpose") === "prefetch";

async function tryRotateWithRefreshToken(refreshToken: string): Promise<AuthState> {
  try {
    const data = await refreshSession(refreshToken, false);
    return { status: "rotated", data };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (DEAD_REFRESH_ERRORS.has(message)) {
      return { status: "dead" };
    }
    return { status: "transient_error" };
  }
}

async function resolveAuthState(
  request: NextRequest,
  shouldValidateSessionToken: boolean
): Promise<AuthState> {
  const sessionToken = request.cookies.get(COOKIE_SESSION_TOKEN_NAME)?.value;
  const refreshToken = request.cookies.get(COOKIE_REFRESH_TOKEN_NAME)?.value;

  if (!sessionToken && !refreshToken) {
    return { status: "anonymous" };
  }

  // Never rotate on OPTIONS/HEAD
  if (NON_ROTATING_METHODS.has(request.method)) {
    return sessionToken ? { status: "valid" } : { status: "anonymous" };
  }

  // 1. If ST exists, verify it on auth-sensitive routes so stale/overwritten ST never causes a ping-pong redirect
  if (sessionToken) {
    if (!shouldValidateSessionToken) {
      return { status: "valid" };
    }

    const tokenStatus = await checkSessionTokenStatus(sessionToken);
    if (tokenStatus === "valid") {
      return { status: "valid" };
    }
    if (tokenStatus === "error") {
      return { status: "transient_error" };
    }

    // ST is invalid/expired in Firestore: rotate via RT if available, otherwise clear stale cookies
    if (refreshToken && !isPrefetch(request)) {
      return tryRotateWithRefreshToken(refreshToken);
    }
    return refreshToken ? { status: "transient_error" } : { status: "dead" };
  }

  // 2. ST is absent, RT is present: rotate atomically unless this is a prefetch
  if (refreshToken) {
    if (isPrefetch(request)) {
      return { status: "transient_error" };
    }
    return tryRotateWithRefreshToken(refreshToken);
  }

  return { status: "anonymous" };
}

function setClearedCookies(response: NextResponse) {
  const options = getSecureCookieOptions({ maxAge: 0 });
  response.cookies.set(COOKIE_SESSION_TOKEN_NAME, "", options);
  response.cookies.set(COOKIE_REFRESH_TOKEN_NAME, "", options);
  return response;
}

function nextWithAuthState(request: NextRequest, authState: AuthState) {
  if (authState.status === "rotated") {
    const { data } = authState;
    request.cookies.set(COOKIE_SESSION_TOKEN_NAME, data.sessionToken);
    if (data.refreshToken) {
      request.cookies.set(COOKIE_REFRESH_TOKEN_NAME, data.refreshToken);
    }

    const response = NextResponse.next({ request });
    response.cookies.set(
      COOKIE_SESSION_TOKEN_NAME,
      data.sessionToken,
      getSecureCookieOptions({ maxAge: secondsUntil(data.sessionExpiresOn) })
    );
    if (data.refreshToken) {
      response.cookies.set(
        COOKIE_REFRESH_TOKEN_NAME,
        data.refreshToken,
        getSecureCookieOptions({ maxAge: secondsUntil(data.refreshExpiresOn) })
      );
    }
    return response;
  }

  if (authState.status === "dead") {
    request.cookies.delete(COOKIE_SESSION_TOKEN_NAME);
    request.cookies.delete(COOKIE_REFRESH_TOKEN_NAME);
    return setClearedCookies(NextResponse.next({ request }));
  }

  return NextResponse.next();
}

function getBrowserLocale(request: NextRequest): Locale {
  const acceptLanguage = request.headers.get("accept-language");
  if (!acceptLanguage) return defaultLocale;

  const preferredLocales = acceptLanguage
    .split(",")
    .map((item) => {
      const [langCode, qPart] = item.trim().split(";");
      const q = qPart ? parseFloat(qPart.replace("q=", "")) : 1.0;
      return { lang: langCode.trim().toLowerCase(), q };
    })
    .sort((a, b) => b.q - a.q);

  for (const { lang } of preferredLocales) {
    if (locales.includes(lang as Locale)) {
      return lang as Locale;
    }
    const primary = lang.split("-")[0] as Locale;
    if (locales.includes(primary)) {
      return primary;
    }
  }

  return defaultLocale;
}

async function resolveRequestLocale(request: NextRequest): Promise<Locale> {
  const sessionToken = request.cookies.get(COOKIE_SESSION_TOKEN_NAME)?.value;
  const refreshToken = request.cookies.get(COOKIE_REFRESH_TOKEN_NAME)?.value;

  if (sessionToken || refreshToken) {
    try {
      const resolved = sessionToken
        ? await getUserSessionByToken(sessionToken)
        : await getUserSessionByRefreshToken(refreshToken!);

      const userLang = (resolved?.user as { language?: string | null })?.language as Locale;
      if (userLang && locales.includes(userLang)) {
        return userLang;
      }
    } catch {
      // fallback to browser locale on error
    }
  }

  return getBrowserLocale(request);
}

export async function proxy(request: NextRequest) {
  const url = request.nextUrl.clone();
  const { pathname } = url;

  if (matchesPrefix(pathname, API_PREFIX)) {
    const isAuthApi = matchesPrefix(pathname, "/api/auth/");
    const authState = await resolveAuthState(request, isAuthApi);
    return nextWithAuthState(request, authState);
  }

  const segments = pathname.split("/").filter(Boolean);
  const locale = segments[0] as Locale;

  if (!locales.includes(locale)) {
    const targetLocale = await resolveRequestLocale(request);
    url.pathname = `/${targetLocale}${pathname === "/" ? "" : pathname}`;
    return NextResponse.redirect(url);
  }

  const routePath = `/${segments.slice(1).join("/")}`;
  const isProtected = PROTECTED_ROUTES.some((route) => matchesPrefix(routePath, route));
  const shouldValidateSession = AUTH_SESSION_CHECK_ROUTES.some((route) =>
    matchesPrefix(routePath, route)
  );

  // Prevent prefetches with missing or stale ST from hitting /profile and poisoning Next.js Router Cache with a /signin redirect
  if (isProtected && isPrefetch(request)) {
    const st = request.cookies.get(COOKIE_SESSION_TOKEN_NAME)?.value;
    if (!st || (await checkSessionTokenStatus(st)) !== "valid") {
      return new NextResponse(null, { status: 204 });
    }
    return NextResponse.next();
  }

  const authState = await resolveAuthState(request, shouldValidateSession);

  if (isProtected && (authState.status === "anonymous" || authState.status === "dead")) {
    const signInUrl = new URL(`/${locale}/signin`, url);
    signInUrl.searchParams.set("return_to", pathname + url.search);
    const redirect = NextResponse.redirect(signInUrl);
    return authState.status === "dead" ? setClearedCookies(redirect) : redirect;
  }

  return nextWithAuthState(request, authState);
}

export const config = {
  matcher: [
    "/((?!_next(?:/|$)|\\.well-known(?:/|$)|favicon\\.ico$|robots\\.txt$|sitemap\\.xml$|manifest\\.webmanifest$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|css|js|map|txt|xml|woff|woff2|ttf|otf|mp4|webm|pdf)$).*)",
  ],
};
