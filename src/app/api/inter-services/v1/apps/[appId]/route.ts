import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { deleteApp, getAppById, updateApp } from "@/lib/oauth/clients";
import {
  handleInterServicePreflight,
  withInterServiceCors,
} from "@/lib/inter-services/cors";
import {
  internalUpdateAppSchema,
  requireInternalServiceAuth,
  serializeInternalApp,
} from "@/lib/inter-services/apps";
import { handleError } from "@/utils/error";

interface RouteContext {
  params: Promise<{ appId: string }>;
}

export function OPTIONS(request: NextRequest) {
  return handleInterServicePreflight(request);
}

/**
 * GET /api/inter-services/v1/apps/:appId
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const guard = await requireInternalServiceAuth(request);
  if (!guard.ok) return guard.response;

  try {
    const { appId } = await context.params;
    const app = await getAppById(appId);

    if (!app) {
      return withInterServiceCors(
        NextResponse.json(
          { success: false, error: `Application '${appId}' not found.` },
          { status: 404 }
        ),
        request
      );
    }

    return withInterServiceCors(
      NextResponse.json({
        success: true,
        app: serializeInternalApp(app),
      }),
      request
    );
  } catch (e: unknown) {
    const em = handleError(e, "Failed to retrieve application");
    return withInterServiceCors(
      NextResponse.json({ success: false, error: em }, { status: 500 }),
      request
    );
  }
}

/**
 * PATCH /api/inter-services/v1/apps/:appId
 */
export async function PATCH(request: NextRequest, context: RouteContext) {
  const guard = await requireInternalServiceAuth(request);
  if (!guard.ok) return guard.response;

  try {
    const { appId } = await context.params;
    const existing = await getAppById(appId);

    if (!existing) {
      return withInterServiceCors(
        NextResponse.json(
          { success: false, error: `Application '${appId}' not found.` },
          { status: 404 }
        ),
        request
      );
    }

    const rawBody: unknown = await request.json().catch(() => null);
    const parsed = internalUpdateAppSchema.safeParse(rawBody);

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
    const appUpdates: Record<string, unknown> = {};
    if (input.name !== undefined) appUpdates.name = input.name;
    if (input.description !== undefined) appUpdates.description = input.description;
    if (input.website !== undefined) appUpdates.website = input.website || null;
    if (input.icon !== undefined) appUpdates.icon = input.icon;

    const clientUpdates: Record<string, unknown> = {};
    if (input.enabled !== undefined) clientUpdates.enabled = input.enabled;
    if (input.is_first_party !== undefined) clientUpdates.is_first_party = input.is_first_party;
    if (input.pkce_required !== undefined) clientUpdates.pkce_required = input.pkce_required;
    if (input.redirect_uris !== undefined) {
      clientUpdates.redirect_uris = JSON.stringify(input.redirect_uris);
    }
    if (input.scopes !== undefined) {
      clientUpdates.scopes = JSON.stringify(input.scopes);
    }
    if (input.client_type !== undefined) {
      clientUpdates.client_type = input.client_type;
      clientUpdates.token_endpoint_auth_method =
        input.client_type === "public" ? "none" : "client_secret_post";
    }

    await updateApp(appId, appUpdates, clientUpdates);
    revalidateTag("oauth-clients", "default");

    const updated = await getAppById(appId);
    if (!updated) {
      return withInterServiceCors(
        NextResponse.json(
          { success: false, error: `Application '${appId}' not found after update.` },
          { status: 404 }
        ),
        request
      );
    }

    return withInterServiceCors(
      NextResponse.json({
        success: true,
        app: serializeInternalApp(updated),
      }),
      request
    );
  } catch (e: unknown) {
    const em = handleError(e, "Failed to update application");
    return withInterServiceCors(
      NextResponse.json({ success: false, error: em }, { status: 500 }),
      request
    );
  }
}

/**
 * DELETE /api/inter-services/v1/apps/:appId
 * Deletes an application (including first-party apps) from ClouAuth.
 */
export async function DELETE(request: NextRequest, context: RouteContext) {
  const guard = await requireInternalServiceAuth(request);
  if (!guard.ok) return guard.response;

  try {
    const { appId } = await context.params;
    const existing = await getAppById(appId);

    if (!existing) {
      return withInterServiceCors(
        NextResponse.json(
          { success: false, error: `Application '${appId}' not found.` },
          { status: 404 }
        ),
        request
      );
    }

    const cleanup = await deleteApp(appId);
    revalidateTag("oauth-clients", "default");

    return withInterServiceCors(
      NextResponse.json({
        success: true,
        deletedAppId: appId,
        cleanup,
        message: `Application '${appId}' deleted from ClouAuth.`,
      }),
      request
    );
  } catch (e: unknown) {
    const em = handleError(e, "Failed to delete application");
    return withInterServiceCors(
      NextResponse.json({ success: false, error: em }, { status: 500 }),
      request
    );
  }
}
