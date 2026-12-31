import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyInterServiceAuth, type InterServiceAuthResult } from "@/lib/inter-services/auth";
import { withInterServiceCors } from "@/lib/inter-services/cors";
import { parseClientScopes, parseRedirectUris } from "@/lib/oauth/scope-utils";
import type { DBUserApp } from "@/lib/oauth/clients";

const DISALLOWED_REDIRECT_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
]);

export const APP_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

export const RESERVED_APP_IDS = new Set([
  "admin",
  "api",
  "auth",
  "system",
  "internal",
  "me",
  "health",
  "service",
  "services",
  "app",
  "apps",
]);

export const appIdSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    APP_ID_REGEX,
    "app_id must be 3-40 lowercase alphanumeric characters or hyphens, starting and ending with a letter or number."
  )
  .refine((val) => !RESERVED_APP_IDS.has(val), "This app_id is reserved.");

export const redirectUriSchema = z.string().trim().refine((val) => {
  if (!val || val.includes("*") || val.includes("#")) return false;
  try {
    const u = new URL(val);
    const protocol = u.protocol.toLowerCase();
    if (DISALLOWED_REDIRECT_SCHEMES.has(protocol)) {
      return false;
    }
    if (protocol === "http:") {
      return (
        u.hostname === "localhost" ||
        u.hostname === "127.0.0.1" ||
        u.hostname === "[::1]"
      );
    }
    if (protocol === "https:") {
      return Boolean(u.hostname);
    }
    return /^[a-z][a-z0-9+.-]*:$/.test(protocol);
  } catch {
    return false;
  }
}, "Each redirect URI must be a valid exact URI without wildcards or fragments.");

export const internalCreateAppSchema = z.object({
  app_id: appIdSlugSchema,
  author_id: z.string().trim().min(1, "author_id is required"),
  name: z
    .string()
    .trim()
    .min(2, "Application name must be at least 2 characters")
    .max(50, "Application name must be at most 50 characters"),
  description: z.string().trim().max(200).optional().nullable(),
  website: z.string().url("Website must be a valid URL").optional().nullable().or(z.literal("")),
  icon: z.string().trim().optional().nullable(),
  redirect_uris: z.array(redirectUriSchema).default([]),
  scopes: z.array(z.string().trim().min(1)).default(["openid", "profile", "email"]),
  client_type: z.enum(["confidential", "public"]).default("confidential"),
  is_first_party: z.boolean().default(true),
  pkce_required: z.boolean().default(true),
});

export const internalUpdateAppSchema = z.object({
  name: z.string().trim().min(2).max(50).optional(),
  description: z.string().trim().max(200).optional().nullable(),
  website: z.string().url("Website must be a valid URL").optional().nullable().or(z.literal("")),
  icon: z.string().trim().optional().nullable(),
  redirect_uris: z.array(redirectUriSchema).optional(),
  scopes: z.array(z.string().trim().min(1)).optional(),
  enabled: z.boolean().optional(),
  client_type: z.enum(["confidential", "public"]).optional(),
  is_first_party: z.boolean().optional(),
  pkce_required: z.boolean().optional(),
});

export interface SerializedInternalApp {
  id: string;
  author_id: string;
  name: string;
  description: string | null;
  icon: string | null;
  website: string | null;
  created_at: string;
  updated_at: string;
  oauth: {
    app_id: string;
    enabled: boolean;
    is_first_party: boolean;
    client_id: string;
    client_type: "confidential" | "public";
    redirect_uris: string[];
    scopes: string[];
    pkce_required: boolean;
    token_endpoint_auth_method: string;
  } | null;
}

export function serializeInternalApp(app: DBUserApp): SerializedInternalApp {
  const oauth = app.oauth;
  return {
    id: app.id,
    author_id: app.author_id,
    name: app.name,
    description: app.description,
    icon: app.icon,
    website: app.website,
    created_at: new Date(app.created_at).toISOString(),
    updated_at: new Date(app.updated_at).toISOString(),
    oauth: oauth
      ? {
          app_id: oauth.app_id,
          enabled: oauth.enabled,
          is_first_party: oauth.is_first_party,
          client_id: oauth.client_id,
          client_type: oauth.client_type === "public" ? "public" : "confidential",
          redirect_uris: parseRedirectUris(oauth.redirect_uris),
          scopes: parseClientScopes(oauth.scopes),
          pkce_required: oauth.pkce_required,
          token_endpoint_auth_method: oauth.token_endpoint_auth_method,
        }
      : null,
  };
}

export async function requireInternalServiceAuth(
  request: NextRequest
): Promise<
  | { ok: true; auth: InterServiceAuthResult }
  | { ok: false; response: NextResponse }
> {
  const auth = await verifyInterServiceAuth(request);

  if (!auth.authorized) {
    return {
      ok: false,
      response: withInterServiceCors(
        NextResponse.json(
          {
            success: false,
            error: auth.error || "Unauthorized",
          },
          { status: auth.status || 401 }
        ),
        request
      ),
    };
  }

  if (!auth.isInternalService) {
    return {
      ok: false,
      response: withInterServiceCors(
        NextResponse.json(
          {
            success: false,
            error: "Forbidden: internal service credentials are required.",
          },
          { status: 403 }
        ),
        request
      ),
    };
  }

  return { ok: true, auth };
}
