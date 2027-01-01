# 🏛️ ClouAuth Architecture & System Design

ClouAuth is a centralized, enterprise-grade **Authentication and OpenID Connect (OIDC 1.0) / OAuth 2.0 Identity Provider (IdP)** designed as the backbone authentication authority for the **clouburstlab** ecosystem and third-party developer applications.

---

## 📐 High-Level System Architecture

ClouAuth combines an edge-capable **Next.js 16 (React 19)** App Router architecture with **Cache Components**, **Partial Prefetching (PPR)**, **Google Cloud Firestore (Firebase Admin SDK v14)** persistence, **Google Cloud Storage (Firebase Storage)** for profile assets, and modular cryptographic microservices.

```mermaid
flowchart TD
    subgraph Clients["Clients & Relying Parties"]
        SPA["Single Page Apps / SPAs\n(PKCE Public Clients)"]
        WebApps["Confidential Web Apps\n(OAuth / OIDC Clients)"]
        InternalApps["clouburstlab Ecosystem Apps\n(Drive, Docs, Internal Services)"]
        Users["End Users\n(Browser / Passkeys / Mobile)"]
    end

    subgraph EdgeLayer["Edge / Reverse Proxy Layer"]
        Proxy["Proxy & Middleware\n(src/proxy.ts)\n• Session Guard & Token Refresh\n• Prefetch-Safe Token Rotation\n• i18n Locale Resolution (6 Locales)\n• Strict Security Headers & CSP"]
    end

    subgraph CoreEngine["ClouAuth Core Engine (Next.js 16 + React 19)"]
        CacheLayer["Cache Components Engine\n• 'use cache' with cacheLife & cacheTag\n• Partial Prefetching (PPR) Static Shells\n• Streaming Suspense with Responsive Skeletons"]

        AuthServer["Auth & Server Actions\n• Passkeys / WebAuthn (@simplewebauthn)\n• Argon2id & WebCrypto Hashing (@node-rs/argon2)\n• TOTP Authenticator (RFC 6238 via otplib)\n• Sudo Mode Step-Up Engine (15-min TTL)\n• Google / GitHub / Microsoft / LinkedIn Login\n• Google reCAPTCHA v3 Bot Verification"]
        
        OIDCServer["OAuth 2.0 & OIDC Server\n• Discovery: /.well-known/openid-configuration\n• Authorize: /api/authorize → /{lang}/consent\n• Token Endpoint: /api/oauth/token\n• UserInfo: /api/oauth/userinfo\n• JWKS: /api/oauth/jwks (.json)\n• Revocation: /api/oauth/revoke\n• Introspection: /api/oauth/introspect"]

        InterServices["Inter-Services Bridge\n• /api/inter-services/v1/user-session\n• /api/inter-services/v1/connected-drives\n• /api/inter-services/v1/email-queue\n• /api/inter-services/v1/apps & /docs"]
        
        KeyManager["Cryptographic Key Engine\n• Dynamic 2048-bit RSA Keypair Rotation (jose)\n• RS256 ID Token Signing\n• Cached Public JWKS with Revalidation"]
    end

    subgraph Storage["Cloud Persistence Layer"]
        Firestore[("Google Cloud Firestore\nFirebase Admin SDK v14\nUsers, Credentials, Sessions, Apps, Keys")]
        FirebaseStorage[("Google Cloud Storage\nFirebase Storage Bucket\nUser Avatars & Assets")]
        EmailWorker["Transactional Email Dispatcher\nResend API / SMTP Fallback"]
    end

    Users --> Proxy
    SPA --> OIDCServer
    WebApps --> OIDCServer
    InternalApps --> InterServices
    Proxy --> CacheLayer
    CacheLayer --> AuthServer
    AuthServer --> Firestore
    AuthServer --> FirebaseStorage
    AuthServer --> EmailWorker
    OIDCServer --> KeyManager
    OIDCServer --> Firestore
    KeyManager --> Firestore
    InterServices --> Firestore
```

---

## 🔐 Authentication & Security Model

### 1. Multi-Factor Authentication (MFA / 2FA)
ClouAuth enforces a defense-in-depth model with multiple verification methods:
- **Passkeys (FIDO2 / WebAuthn):** Native passwordless and multi-factor biometric authentication implemented via `@simplewebauthn/server` and `@simplewebauthn/browser`. Includes authenticator signature counter tracking to detect authenticator cloning.
- **Time-Based One-Time Password (TOTP):** Fully compliant with RFC 6238 (Google Authenticator, Authy, 1Password) using Base32 shared secrets and clock drift tolerance.
- **Email OTP:** High-entropy 6-digit verification codes hashed before storage, accompanied by attempt tracking and lockout backoff to mitigate brute-force attempts.
- **Emergency Recovery Codes:** Single-use cryptographically random recovery codes generated and stored hashed in Firestore (`users/{id}/recovery_codes`).

### 2. Sudo Mode (Step-Up Authentication)
Privileged actions (such as generating recovery codes, updating passwords, modifying OAuth developer client secrets, and account deletion) require the user to enter **Sudo Mode**:
- A temporary, time-bounded challenge token (TTL: 15 minutes) is generated after re-verifying credentials or passkeys.
- The state is cryptographically bound to the current session and verified before executing privileged server actions (`src/actions/auth/sudo.actions.ts`).

### 3. Session Lifecycle & Token Rotation
ClouAuth utilizes an opaque, compound session token model rather than naive stateless JWTs for primary user sessions:

```mermaid
sequenceDiagram
    autonumber
    actor User as User Browser
    participant Proxy as ClouAuth Proxy (src/proxy.ts)
    participant Engine as Session Engine (src/lib/session.ts)
    participant DB as Google Cloud Firestore

    User->>Proxy: Request with session_token cookie
    Proxy->>Engine: Validate session_token (sessionId.secret)
    alt Session Valid & Active
        Engine->>DB: Query user_sessions by sessionId & sha256(secret)
        DB-->>Proxy: Valid Session & User Profile
        Proxy-->>User: Serve Protected Resource
    else Session Expired but Refresh Token Present
        Note over Proxy: Guarded against prefetch requests
        Proxy->>Engine: refreshSession(refresh_token)
        Engine->>DB: Lookup session by sessionId
        alt Token Replay Detected (Out of 2-min Grace Period)
            Engine->>DB: Revoke entire session tree
            Engine-->>Proxy: Replay attack error
            Proxy-->>User: 302 Redirect to /signin
        else Token Valid (Active or 2-min Grace Period)
            Engine->>Engine: Generate new rawSessionToken & rawRefreshToken
            Engine->>DB: Update hashes, previous_refresh_token_hash, & TTL
            Engine-->>Proxy: New session_token & refresh_token
            Proxy->>User: Set-Cookie: new session_token & refresh_token
            Proxy-->>User: Serve Protected Resource
        end
    end
```

Key security mechanisms of the session architecture:
- **Compound Token Structure:** `sessionToken` = `${sessionId}.${randomHex}`. The database only stores `sha256(randomHex)`. Even full database read access does not leak usable session cookies.
- **Timing-Safe Comparison:** All token matching uses `crypto.timingSafeEqual` to eliminate timing side-channel attacks.
- **Refresh Token Rotation & Replay Detection:** Every token refresh revokes the existing refresh token and generates a new pair. If an older refresh token is presented outside a **2-minute grace period** (designed to absorb network retries and race conditions), the entire session family is immediately revoked as a suspected replay attack.
- **Prefetch Safety:** In `src/proxy.ts`, prefetch requests (`Purpose: prefetch`, `Sec-Purpose: prefetch`, `Next-Router-Prefetch`) are prevented from triggering token rotations to avoid consuming single-use refresh tokens prematurely.
- **Device & Geolocation Fingerprinting:** Sessions capture user-agent, operating system, browser, IP address, and a long-lived device identifier (`clou_device_id`) to alert users to unrecognized logins.

---

## ⚡ Cache Components & Partial Prefetching (PPR)

ClouAuth utilizes Next.js 16's Cache Components architecture:
- **`cacheComponents: true` & `partialPrefetching: true`:** Enables static App Shell prerendering combined with server-streaming dynamic Suspense boundaries.
- **Selective Caching Boundaries (`'use cache'`):**
  - `getDictionary`: Cached with `cacheLife("max")` and tagged by locale and namespace (`i18n:${locale}:${namespace}`).
  - `getProfileRecord`: Public profile lookups cached with `cacheLife("hours")` and tagged by username (`public-profile:${username}`).
  - `findOAuthClient`: Cached with `cacheLife("hours")` and tagged by client ID (`oauth-client:${clientId}`).
  - `getActivePublicJwks`: Signing keys cached with `cacheLife("hours")` and tagged (`sso-signing-keys`).
- **Atomic Cache Revalidation:** Mutations call `revalidateTag(tag, "default")` to invalidate only the affected profile or application data.
- **Zero-Layout-Shift Skeletons:** Each dynamic route is wrapped in a `<Suspense>` boundary backed by responsive skeletons matching the exact geometry of the server-rendered components.

---

## 🌐 OpenID Connect (OIDC) & OAuth 2.0 Server

ClouAuth functions as a certified-compliant Identity Provider exposing standard discovery and endpoint contracts:

### Discovery Document
Available at `/.well-known/openid-configuration`:
- **Issuer:** `https://auth.clouburstlab.com`
- **Supported Response Types:** `code`
- **Supported Grant Types:** `authorization_code`, `refresh_token`, `client_credentials`
- **Signing Algorithm:** `RS256`
- **PKCE Code Challenge:** `S256` (RFC 7636 mandatory for public clients)
- **Token Endpoint Auth Methods:** `client_secret_basic`, `client_secret_post`, `none`

### Asymmetric Key Management (RS256 JWKS)
- ClouAuth manages 2048-bit RSA key pairs dynamically generated via `jose`.
- Private keys (encrypted at rest with AES-256-GCM) sign OIDC ID tokens and access tokens; public keys are exported as JSON Web Keys (JWK) and published at `/api/oauth/jwks` (and `/api/oauth/jwks.json`).
- Automatic key rotation is supported with zero client downtime by preserving active and valid historical keys in the `signing_keys` collection in Firestore.

---

## 🗄️ Database Architecture (Google Cloud Firestore)

The data layer uses Google Cloud Firestore collections and user subcollections managed via the Firebase Admin SDK (`src/lib/firebase.ts`):

| Collection / Subcollection | Description | Key Documents & Fields |
| :--- | :--- | :--- |
| `users` | Primary user identity, profile, preferences, notifications, and account status | `username`, `first_name`, `last_name`, `bio`, `avatar`, `preferences`, `notifications`, `account_status`, `two_factor` |
| `users/{id}/security` | Per-user credential documents (`password`, `totp`) | `password_hash` (Argon2id), `failed_attempts`, `locked_until`, encrypted TOTP `secret` |
| `users/{id}/passkeys` | Registered FIDO2 / WebAuthn authenticators | `credential_id`, `public_key`, `sign_count`, `device_name`, `rp_id` |
| `users/{id}/recovery_codes` | Hashed emergency backup codes | `code_hash`, `used`, `created_on`, `used_on` |
| `users/{id}/oauth_accounts` | Linked social logins and cloud drive OAuth tokens | `provider` (`google`, `github`, `microsoft`, `linkedin`, `google_drive`, `onedrive`, `dropbox`), encrypted `access_token` & `refresh_token`, `expires_at` |
| `users/{id}/emails`, `phones`, `addresses` | Contact records and physical addresses | `address`, `verified`, `is_primary`, address fields |
| `users/{id}/security_activities` | Per-user audit log of logins, password changes, MFA, and OAuth events | `event`, `title`, `description`, `ip_address`, `user_agent`, `device`, `city`, `country`, `status` |
| `usernames`, `user_emails`, `passkey_credentials`, `oauth_account_index` | Unique lookup index collections for transactional uniqueness and fast O(1) lookup | Maps normalized username/email/credential/provider key to `userId` |
| `user_sessions` | Active sessions and refresh token rotation chains | `token_hash`, `refresh_token_hash`, `previous_refresh_token_hash`, `expires_on`, `last_authenticated_on` |
| `temp_sessions` | Ephemeral 2FA, account re-enable, email change, and Sudo step-up sessions | `user_id`, `flow_type` / `type`, `code_hash`, `challenge`, `expires_on` |
| `user_apps` | Developer and first-party registered applications | `name`, `description`, `icon`, `website`, `author_id`, `created_at` |
| `oauth_clients` & `oauth_client_ids` | OAuth 2.0 client credentials/config and `client_id` → `appId` lookup index | `client_id`, `client_secret_hash`, `redirect_uris`, `scopes`, `client_type`, `pkce_required`, `is_first_party` |
| `oauth_consents` | User-granted OAuth application consents (`{userId}_{clientId}`) | `user_id`, `client_id`, `scopes`, `revoked_at` |
| `revoked_tokens` | Revoked/redeemed OAuth JWT `jti` entries (single-use auth codes, rotated refresh tokens, revoked tokens) | `jti`, `expires_at` |
| `signing_keys` | Rotated RS256 private and public keypairs | `kid`, `public_jwk`, encrypted `private_pem`, `status` (`active`/`retired`), `created_at` |
| `email_queue` | Asynchronous transactional email queue | `userId`, `to`, `subject`, `templateId`, `data`, `retryCount`, `isComplete`, `nextRetryAt` |
| `graveyard` | Minimal compliance audit archive for deleted accounts | `user_id`, `username`, `email`, `deletion_reason`, `deleted_on` |

> **Note:** OAuth authorization codes, access tokens, and refresh tokens are issued as signed JWTs (`HS256` / `RS256`) with single-use redemption and revocation tracked via `revoked_tokens`.

---

## 🔗 Inter-Services Bridge & Microservices

ClouAuth powers single sign-on across the entire **clouburstlab** portfolio:
- **`/api/inter-services/v1/user-session`:** Validates cross-subdomain sessions (`*.clouburstlab.com`) via cookies or machine-to-machine bearer tokens. Supports granular field scoping (`id`, `username`, `email`, `avatar`, `preferences`, etc.).
- **`/api/inter-services/v1/connected-drives`:** Securely retrieves and refreshes upstream OAuth tokens for third-party cloud drives (Google Drive, Microsoft OneDrive, Dropbox) on behalf of internal services.
- **`/api/inter-services/v1/email-queue`:** Decoupled asynchronous email delivery pipeline with exponential backoff and retry tracking via Resend.
- **`/api/inter-services/v1/apps`:** Internal service API to list, provision, update, rotate secrets, and delete OAuth applications programmatically.
- **`/api/inter-services/v1/docs`:** Machine-readable markdown/JSON bridge documentation for internal services and AI agents.
