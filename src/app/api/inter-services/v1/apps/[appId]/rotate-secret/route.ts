import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { getAppById, updateApp } from "@/lib/oauth/clients";
import { hashClientSecret } from "@/lib/security/hash";
import {
  handleInterServicePreflight,
  withInterServiceCors,
} from "@/lib/inter-services/cors";
import { requireInternalServiceAuth } from "@/lib/inter-services/apps";
import { handleError } from "@/utils/error";

interface RouteContext {
  params: Promise<{ appId: string }>;
}

export function OPTIONS(request: NextRequest) {
  return handleInterServicePreflight(request);
}

/**
 * POST /api/inter-services/v1/apps/:appId/rotate-secret
 * Generates a new Argon2-hashed client secret for a confidential application.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const guard = await requireInternalServiceAuth(request);
  if (!guard.ok) return guard.response;

  try {
    const { appId } = await context.params;
    const app = await getAppById(appId);

    if (!app || !app.oauth) {
      return withInterServiceCors(
        NextResponse.json(
          { success: false, error: `Application '${appId}' not found.` },
          { status: 404 }
        ),
        request
      );
    }

    if (app.oauth.client_type === "public") {
      return withInterServiceCors(
        NextResponse.json(
          {
            success: false,
            error: "Public clients do not use client secrets.",
          },
          { status: 400 }
        ),
        request
      );
    }

    const newSecret = `cbl_sec_${crypto.randomBytes(24).toString("hex")}`;
    const clientSecretHash = await hashClientSecret(newSecret);

    await updateApp(appId, {}, { client_secret_hash: clientSecretHash });
    revalidateTag("oauth-clients", "default");

    return withInterServiceCors(
      NextResponse.json({
        success: true,
        app_id: appId,
        client_id: app.oauth.client_id,
        client_secret: newSecret,
      }),
      request
    );
  } catch (e: unknown) {
    const em = handleError(e, "Failed to rotate client secret");
    return withInterServiceCors(
      NextResponse.json({ success: false, error: em }, { status: 500 }),
      request
    );
  }
}
