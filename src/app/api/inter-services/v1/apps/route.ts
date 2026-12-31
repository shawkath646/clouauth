import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { createApp, listAllApps } from "@/lib/oauth/clients";
import { hashClientSecret } from "@/lib/security/hash";
import {
  handleInterServicePreflight,
  withInterServiceCors,
} from "@/lib/inter-services/cors";
import {
  internalCreateAppSchema,
  requireInternalServiceAuth,
  serializeInternalApp,
} from "@/lib/inter-services/apps";
import { handleError } from "@/utils/error";

export function OPTIONS(request: NextRequest) {
  return handleInterServicePreflight(request);
}

/**
 * GET /api/inter-services/v1/apps
 * Lists registered applications in ClouAuth.
 * Optional query params: ?author_id=<id>&first_party=true
 */
export async function GET(request: NextRequest) {
  const guard = await requireInternalServiceAuth(request);
  if (!guard.ok) return guard.response;

  try {
    const authorId = request.nextUrl.searchParams.get("author_id") || undefined;
    const firstPartyOnly = request.nextUrl.searchParams.get("first_party") === "true";

    const apps = await listAllApps({ authorId, firstPartyOnly });
    const serialized = apps.map(serializeInternalApp);

    return withInterServiceCors(
      NextResponse.json({
        success: true,
        count: serialized.length,
        apps: serialized,
      }),
      request
    );
  } catch (e: unknown) {
    const em = handleError(e, "Failed to list applications");
    return withInterServiceCors(
      NextResponse.json({ success: false, error: em }, { status: 500 }),
      request
    );
  }
}

/**
 * POST /api/inter-services/v1/apps
 * Provisions a new (default first-party) application & OAuth client in ClouAuth.
 */
export async function POST(request: NextRequest) {
  const guard = await requireInternalServiceAuth(request);
  if (!guard.ok) return guard.response;

  try {
    const rawBody: unknown = await request.json().catch(() => null);
    const parsed = internalCreateAppSchema.safeParse(rawBody);

    if (!parsed.success) {
      return withInterServiceCors(
        NextResponse.json(
          {
            success: false,
            error: parsed.error.issues[0]?.message || "Invalid request payload",
            issues: parsed.error.issues,
          },
          { status: 400 }
        ),
        request
      );
    }

    const input = parsed.data;
    const isPublic = input.client_type === "public";
    const clientId = `cbl_${crypto.randomBytes(12).toString("hex")}`;
    const clientSecret = isPublic ? undefined : `cbl_sec_${crypto.randomBytes(24).toString("hex")}`;
    const clientSecretHash = clientSecret ? await hashClientSecret(clientSecret) : null;

    const { app, oauth } = await createApp(
      input.author_id,
      {
        id: input.app_id,
        name: input.name,
        description: input.description || null,
        icon: input.icon || null,
        website: input.website || null,
      },
      {
        client_id: clientId,
        client_secret_hash: clientSecretHash,
        client_type: input.client_type,
        redirect_uris: JSON.stringify(input.redirect_uris),
        scopes: JSON.stringify(input.scopes),
        pkce_required: input.pkce_required,
        token_endpoint_auth_method: isPublic ? "none" : "client_secret_post",
        is_first_party: input.is_first_party,
      }
    );

    revalidateTag("oauth-clients", "default");
    revalidateTag(`oauth-client:${clientId}`, "default");

    return withInterServiceCors(
      NextResponse.json(
        {
          success: true,
          app: serializeInternalApp({ ...app, oauth }),
          credentials: {
            client_id: clientId,
            ...(clientSecret ? { client_secret: clientSecret } : {}),
          },
        },
        { status: 201 }
      ),
      request
    );
  } catch (e: unknown) {
    const code =
      typeof e === "object" && e !== null && "code" in e
        ? String((e as { code?: unknown }).code)
        : undefined;

    if (code === "APP_ID_EXISTS" || code === "P2002") {
      return withInterServiceCors(
        NextResponse.json(
          {
            success: false,
            error: e instanceof Error ? e.message : "Application or client ID already exists.",
          },
          { status: 409 }
        ),
        request
      );
    }

    const em = handleError(e, "Failed to register application");
    return withInterServiceCors(
      NextResponse.json({ success: false, error: em }, { status: 500 }),
      request
    );
  }
}
