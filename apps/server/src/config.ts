export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/huddle',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-secret-change-me',
  port: Number(process.env.PORT ?? 4000),
  appUrl: process.env.APP_URL ?? 'http://localhost:5173',
  corsOrigins: (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  uploadDir: process.env.UPLOAD_DIR ?? './uploads',
  redisUrl: process.env.REDIS_URL || null,
  // ---- auth
  /** Outgoing email, e.g. smtp://user:pass@smtp.example.com:587 (unset: emails are printed to the log). */
  smtpUrl: process.env.SMTP_URL || null,
  /** Brevo transactional email API key. Takes precedence over SMTP_URL when set. */
  brevoApiKey: process.env.BREVO_API_KEY || null,
  /** Override for tests only. */
  brevoApiUrl: process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email',
  mailFrom: process.env.MAIL_FROM || 'Huddle <no-reply@localhost>',
  /** Public URL of this API (used for the Google OAuth redirect URI). Defaults to APP_URL in production. */
  apiPublicUrl: (process.env.API_PUBLIC_URL || (process.env.NODE_ENV === 'production' ? process.env.APP_URL : '') || `http://localhost:${process.env.PORT ?? 4000}`).replace(/\/$/, ''),
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    authUrl: process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
  },
  // ---- signin: Sign in with Apple (.env fallbacks; the platform console wins). URLs overridable for tests only.
  apple: {
    servicesId: process.env.APPLE_SERVICES_ID || '',
    teamId: process.env.APPLE_TEAM_ID || '',
    keyId: process.env.APPLE_KEY_ID || '',
    /** .p8 contents; literal "\n" sequences are turned into newlines (one-line .env values). */
    privateKey: (process.env.APPLE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    bundleIds: process.env.APPLE_BUNDLE_IDS || '',
    authUrl: process.env.APPLE_AUTH_URL || 'https://appleid.apple.com/auth/authorize',
    tokenUrl: process.env.APPLE_TOKEN_URL || 'https://appleid.apple.com/auth/token',
    keysUrl: process.env.APPLE_KEYS_URL || 'https://appleid.apple.com/auth/keys',
    /** Apple doesn't document PKCE for the web flow; set to 1 to send code_challenge/code_verifier anyway. */
    usePkce: process.env.APPLE_USE_PKCE === '1',
  },
  /** Deep-link prefixes the mobile app may ask to be sent back to after Google sign-in. */
  // ---- inbox
  // Claude API keys are per workspace (Admin → AI); ANTHROPIC_API_KEY is only a legacy fallback that a
  // platform admin can allow (lib/runtimeConfig.ts serverAnthropicKey).
  /** Default AI summaries each person may request per hour, until a workspace sets its own (cache hits are free). */
  aiSummariesPerHour: Number(process.env.AI_SUMMARIES_PER_HOUR || 20),
  mobileRedirects: (process.env.MOBILE_AUTH_REDIRECTS || 'huddle://').split(',').map((s) => s.trim()).filter(Boolean),
};

if (process.env.NODE_ENV === 'production' && config.jwtSecret === 'dev-secret-change-me') {
  throw new Error('JWT_SECRET must be set in production');
}
