import { getEnv } from "@/utils/env.server";
import { IOAuthProvider, OAuthTokens, OAuthUserProfile } from "../types";

export class LinkedinOAuthProvider implements IOAuthProvider {
  private clientId = getEnv("LINKEDIN_CLIENT_ID", true);
  private clientSecret = getEnv("LINKEDIN_CLIENT_SECRET", true);
  private redirectUri = `${getEnv("NEXT_PUBLIC_BASE_URL", true) || "http://localhost:3000"}/api/oauth/callback/linkedin`;

  getAuthorizationUrl(state: string): string {
    if (!this.clientId) {
      throw new Error(
        "LinkedIn integration is not configured. Please set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET in your environment."
      );
    }

    const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
    url.searchParams.append("response_type", "code");
    url.searchParams.append("client_id", this.clientId);
    url.searchParams.append("redirect_uri", this.redirectUri);
    url.searchParams.append("scope", "openid profile email");
    url.searchParams.append("state", state);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<OAuthTokens> {
    if (!this.clientId || !this.clientSecret) {
      throw new Error("LinkedIn integration is not configured.");
    }

    const response = await fetch(
      "https://www.linkedin.com/oauth/v2/accessToken",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: this.clientId,
          client_secret: this.clientSecret,
          redirect_uri: this.redirectUri,
        }),
      }
    );

    if (!response.ok) {
      const errorData = await response.text();
      throw new Error(`Failed to exchange code with LinkedIn: ${errorData}`);
    }

    const data = await response.json();
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: data.expires_in
        ? Math.floor(Date.now() / 1000) + data.expires_in
        : undefined,
    };
  }

  async getUserProfile(accessToken: string): Promise<OAuthUserProfile> {
    const response = await fetch("https://api.linkedin.com/v2/userinfo", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      throw new Error("Failed to fetch user profile from LinkedIn");
    }

    const data = await response.json();
    const fullName =
      data.name ||
      [data.given_name, data.family_name].filter(Boolean).join(" ") ||
      "LinkedIn User";

    return {
      id: data.sub,
      email: data.email,
      emailVerified: Boolean(data.email_verified),
      name: fullName,
      avatar: data.picture,
    };
  }
}
