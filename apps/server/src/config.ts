export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/huddle',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-secret-change-me',
  port: Number(process.env.PORT ?? 4000),
  appUrl: process.env.APP_URL ?? 'http://localhost:5173',
  /** comingsoon: mask the web frontend with a Coming Soon page; platform admins get through via /platform. */
  comingSoon: /^(1|true|on|yes)$/i.test(process.env.COMING_SOON ?? ''),
  corsOrigins: (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  uploadDir: process.env.UPLOAD_DIR ?? './uploads',
  redisUrl: process.env.REDIS_URL || null,
  /**
   * harden (P1-1): which proxies' X-Forwarded-For to trust for req.ip (rate limits, sessions).
   * Unset/false: none (the server faces clients directly). docker-compose sets 1 (Caddy in front).
   * true | a hop count | comma-separated IPs/CIDRs (e.g. "loopback,10.0.0.0/8").
   */
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  // ---- auth
  /** Outgoing email, e.g. smtp://user:pass@smtp.example.com:587 (unset: emails are printed to the log). */
  smtpUrl: process.env.SMTP_URL || null,
  /** Brevo transactional email API key. Takes precedence over SMTP_URL when set. */
  brevoApiKey: process.env.BREVO_API_KEY || null,
  /** Override for tests only. */
  brevoApiUrl: process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email',
  mailFrom: process.env.MAIL_FROM || 'Broken <no-reply@localhost>',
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
  // ---- billing: Stripe (hosted plans). Unset = billing off and every workspace has every feature.
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
    /** Recurring per-member price ids from the Stripe dashboard. */
    prices: {
      pro_month: process.env.STRIPE_PRICE_PRO_MONTHLY || '',
      pro_year: process.env.STRIPE_PRICE_PRO_YEARLY || '',
      business_month: process.env.STRIPE_PRICE_BUSINESS_MONTHLY || '',
      business_year: process.env.STRIPE_PRICE_BUSINESS_YEARLY || '',
    },
    /** Override for tests only. */
    apiUrl: process.env.STRIPE_API_URL || 'https://api.stripe.com',
  },
  mobileRedirects: (process.env.MOBILE_AUTH_REDIRECTS || 'huddle://').split(',').map((s) => s.trim()).filter(Boolean),
};

if (process.env.NODE_ENV === 'production' && config.jwtSecret === 'dev-secret-change-me') {
  throw new Error('JWT_SECRET must be set in production');
}

/** harden: TRUST_PROXY → Fastify's trustProxy option. */
export function parseTrustProxy(v: string | undefined): boolean | string | ((addr: string, hop: number) => boolean) {
  const x = (v ?? '').trim();
  if (!x || /^(false|0|no|off)$/i.test(x)) return false;
  if (/^(true|yes|on)$/i.test(x)) return true;
  if (/^\d+$/.test(x)) {
    const hops = Number(x);
    return (_addr: string, hop: number) => hop < hops; // trust the nearest N proxies
  }
  return x;
}
