export interface SessionData {
    sessionToken: string;
    refreshToken: string | null;
    sessionExpiresOn: Date;
    refreshExpiresOn: Date;
}

export interface DBUserSession {
    id: string;
    user_id: string;
    session_token_hash: string;
    previous_session_token_hash?: string | null;
    previous_session_expires_on?: Date | string | null;
    refresh_token_hash: string;
    previous_refresh_token_hash?: string | null;
    created_on: Date | string;
    updated_on: Date | string;
    last_authenticated_on?: Date | string;
    session_expires_on: Date | string;
    expires_on: Date | string;
    revoked_on?: Date | string | null;
    ip_address?: string | null;
    user_agent?: string | null;
    device_name?: string | null;
    device_fingerprint?: string | null;
}

export type SafeDBUserSession = Omit<
    DBUserSession,
    | 'session_token_hash'
    | 'previous_session_token_hash'
    | 'refresh_token_hash'
    | 'previous_refresh_token_hash'
>;

export interface DBTempSession {
    id: string;
    user_id: string;
    auth_method?: string | null;
    flow_type?: string | null;
    ip_address?: string | null;
    user_agent?: string | null;
    payload?: string | null;
    challenge?: string | null;
    code_hash?: string | null;
    failed_attempts: number;
    locked_until?: Date | null;
    remember_me: boolean;
    type?: string | null;
    destination?: string | null;
    two_step_processed: boolean;
    created_on: Date;
    expires_on: Date;
}
