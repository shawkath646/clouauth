import { connection, NextRequest, NextResponse } from "next/server";
import { getUserSession } from "@/lib/session";
import {
  handleInterServicePreflight,
  withInterServiceCors,
} from "@/lib/inter-services/cors";
import { handleError } from "@/utils/error";

export function OPTIONS(request: NextRequest) {
  return handleInterServicePreflight(request);
}

export async function GET(request: NextRequest) {
  await connection();

  try {
    const sessionData = await getUserSession();

    if (!sessionData) {
      return withInterServiceCors(
        NextResponse.json(
          { success: false, error: "Unauthorized" },
          { status: 401 }
        ),
        request
      );
    }

    return withInterServiceCors(
      NextResponse.json({ success: true, data: sessionData }),
      request
    );
  } catch (e: unknown) {
    const em = handleError(e, "Failed to execute GET");
    return withInterServiceCors(
      NextResponse.json({ success: false, error: em }, { status: 500 }),
      request
    );
  }
}
