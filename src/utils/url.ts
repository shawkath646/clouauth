import { locales } from "@/lib/i18n/config";
import type { Route } from "next";

const AUTH_PATHS = ["/signin", "/signup"];
const matches = (path: string, prefix: string) =>
  path === prefix || path.startsWith(`${prefix}/`);

const isAllowedExternalReturnOrigin = (parsed: URL): boolean => {
  const host = parsed.hostname.toLowerCase();

  // First-party ClouburstLab domains over HTTPS (never allow bouncing back to auth's own /signin or /signup)
  if (
    parsed.protocol === "https:" &&
    (host === "clouburstlab.com" || host.endsWith(".clouburstlab.com"))
  ) {
    if (host === "auth.clouburstlab.com") {
      const segments = parsed.pathname.split("/").filter(Boolean);
      const pathWithoutLocale = `/${(locales as readonly string[]).includes(segments[0] ?? "") ? segments.slice(1).join("/") : segments.join("/")}`;
      if (AUTH_PATHS.some((p) => matches(pathWithoutLocale, p))) {
        return false;
      }
    }
    return true;
  }

  // Local development origins (localhost / 127.0.0.1)
  if (
    process.env.NODE_ENV !== "production" &&
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    (host === "localhost" || host === "127.0.0.1")
  ) {
    return true;
  }

  return false;
};

export function getSafeReturnTo(
  raw: string | null | undefined,
  locale: string,
  fallback = "/profile"
): Route {
  const fallbackUrl = `/${locale}${fallback}` as Route;
  if (!raw) {
    return fallbackUrl;
  }

  const trimmed = raw.trim();

  // 1. Allow trusted first-party absolute URLs (e.g. https://console.clouburstlab.com or dev localhost)
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    try {
      const parsed = new URL(trimmed);
      if (isAllowedExternalReturnOrigin(parsed)) {
        return parsed.toString() as Route;
      }
    } catch {
      return fallbackUrl;
    }
    return fallbackUrl;
  }

  // 2. Same-origin relative paths
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return fallbackUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, "http://localhost");
  } catch {
    return fallbackUrl;
  }
  if (parsed.origin !== "http://localhost") return fallbackUrl;

  const segments = parsed.pathname.split("/").filter(Boolean);
  const hasLocale = (locales as readonly string[]).includes(segments[0] ?? "");
  const path = `/${(hasLocale ? segments.slice(1) : segments).join("/")}`;
  if (AUTH_PATHS.some((p) => matches(path, p))) return fallbackUrl;

  const target = hasLocale
    ? parsed.pathname
    : `/${locale}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  return `${target}${parsed.search}${parsed.hash}` as Route;
}
