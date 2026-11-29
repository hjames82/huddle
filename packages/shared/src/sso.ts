/**
 * sso: enterprise single sign-on (SAML 2.0 and OpenID Connect) per workspace, verified email
 * domains, the SSO enforcement policy, and SCIM 2.0 provisioning. Shared by server, web and
 * mobile so all three agree on who must use SSO.
 *
 * Only type imports from ./auth, ./platform and ./types here (they must stay free of cycles).
 */
import type { AccessProblem, SessionMethod } from './auth';
import type { SecretStatus } from './platform';
import type { Role } from './types';

// ---------------------------------------------------------------- policy

/**
 * - optional: people may use SSO or any other allowed method;
 * - members: everyone except owners must have signed in with this workspace's SSO (owners keep
 *   their usual method as a break-glass way in, e.g. when the identity provider is down);
 * - everyone: owners too.
 */
export type SsoEnforcement = 'optional' | 'members' | 'everyone';
export const SSO_ENFORCEMENTS: SsoEnforcement[] = ['optional', 'members', 'everyone'];
export const SSO_ENFORCEMENT_LABELS: Record<SsoEnforcement, { title: string; description: string }> = {
  optional: { title: 'Optional', description: 'People can sign in with SSO or any other allowed method.' },
  members: { title: 'Required for members', description: 'Everyone except owners must use SSO. Owners can still use their password, in case the identity provider is down.' },
  everyone: { title: 'Required for everyone', description: 'Owners too. Only choose this once you have signed in with SSO yourself.' },
};

export type SsoProtocol = 'saml' | 'oidc';
export const SSO_PROTOCOL_LABELS: Record<SsoProtocol, string> = { saml: 'SAML 2.0', oidc: 'OpenID Connect' };

/** The workspace's SSO policy as the access check needs it. */
export interface SsoPolicy {
  enforcement: SsoEnforcement;
  /** SSO sessions count as two-factor authenticated (the identity provider enforces MFA). */
  trustIdpMfa: boolean;
}

/** Who is asking, for the SSO access check. */
export interface SsoWho {
  method: SessionMethod;
  /** The workspace whose SSO connection created the session, if any. */
  ssoWorkspaceId?: string | null;
}

/** Must this person sign in with the workspace's SSO first? null when they're fine. */
export function ssoAccessProblem(policy: SsoPolicy | null, workspaceId: string, role: Role, who: SsoWho, workspaceName = 'This workspace'): AccessProblem | null {
  if (!policy || policy.enforcement === 'optional' || who.method === 'internal') return null;
  if (who.method === 'sso' && who.ssoWorkspaceId === workspaceId) return null;
  if (policy.enforcement === 'members' && role === 'owner') return null;
  return { code: 'sign_in_method_required', message: `${workspaceName} requires signing in with single sign-on (SSO)`, methods: ['sso'] };
}

/** Who can configure SSO, verified domains and SCIM (owners only; admins can look). */
export const canManageSso = (role: Role) => role === 'owner';

// ---------------------------------------------------------------- domains

/** The DNS TXT record value that proves a workspace controls a domain. */
export const domainVerificationRecord = (token: string) => `huddle-verification=${token}`;

const DOMAIN_RE = /^(?=.{3,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/;

/** "Example.COM." → "example.com"; null when it isn't a plausible domain name. */
export function normalizeDomain(input: string): string | null {
  const d = input.trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '');
  return DOMAIN_RE.test(d) ? d : null;
}

/** The domain of an email address, lowercased ("" when there is none). */
export const emailDomainOf = (email: string) => (email.split('@')[1] ?? '').trim().toLowerCase();

// ---------------------------------------------------------------- attribute mapping

/** Which assertion attribute (SAML) or claim (OIDC) holds each profile field. Empty = defaults. */
export interface SsoAttributeMap {
  email?: string;
  firstName?: string;
  lastName?: string;
  displayName?: string;
}

/** Names tried, in order, when no mapping is set (Okta, Microsoft Entra ID, Google Workspace, generic). */
export const DEFAULT_SAML_ATTRIBUTES: Record<keyof SsoAttributeMap, string[]> = {
  email: [
    'email',
    'mail',
    'Email',
    'emailAddress',
    'urn:oid:0.9.2342.19200300.100.1.3',
    'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
    'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
  ],
  firstName: ['firstName', 'givenName', 'given_name', 'urn:oid:2.5.4.42', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname'],
  lastName: ['lastName', 'surname', 'sn', 'family_name', 'urn:oid:2.5.4.4', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname'],
  displayName: ['displayName', 'name', 'urn:oid:2.16.840.1.113730.3.1.241', 'http://schemas.microsoft.com/identity/claims/displayname'],
};
export const DEFAULT_OIDC_CLAIMS: Record<keyof SsoAttributeMap, string[]> = {
  email: ['email', 'upn', 'preferred_username'],
  firstName: ['given_name'],
  lastName: ['family_name'],
  displayName: ['name'],
};

/** The profile an identity provider asserted, after attribute mapping. */
export interface SsoProfile {
  /** SAML NameID / OIDC sub. */
  subject: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  displayName: string | null;
}

/** "Ada Lovelace" from whatever the identity provider sent. */
export function ssoDisplayName(p: Pick<SsoProfile, 'displayName' | 'firstName' | 'lastName' | 'email'>): string {
  const full = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
  return (p.displayName?.trim() || full || p.email?.split('@')[0] || 'New member').slice(0, 80);
}

// ---------------------------------------------------------------- API shapes

export interface SsoSettings extends SsoPolicy {
  /** Create accounts (and memberships) for people from verified domains on their first SSO sign-in. */
  jitProvisioning: boolean;
  /** Role given to people who join through SSO. */
  jitRole: 'member';
  updatedAt: string | null;
}

export interface SsoCertificateInfo {
  /** SHA-256 fingerprint, colon-separated. */
  fingerprint: string;
  subject: string;
  notAfter: string;
  expired: boolean;
}

export interface SsoConnection {
  id: string;
  protocol: SsoProtocol;
  name: string;
  enabled: boolean;
  attributeMap: SsoAttributeMap;
  /** Verified domains that sign in through this connection. */
  domains: string[];
  // SAML
  saml?: {
    idpEntityId: string;
    idpSsoUrl: string;
    /** HTTP-Redirect (default) or HTTP-POST for the AuthnRequest. */
    idpBinding: 'redirect' | 'post';
    certificates: SsoCertificateInfo[];
    /** Allow sign-ins started from the identity provider's dashboard (no AuthnRequest). Off by default. */
    idpInitiated: boolean;
    /** Give these to the identity provider. */
    sp: { entityId: string; acsUrl: string; metadataUrl: string };
  };
  // OIDC
  oidc?: {
    issuer: string;
    clientId: string;
    clientSecret: SecretStatus;
    scopes: string;
    /** Endpoints found by discovery (null until it has run). */
    discovered: { authorizationEndpoint: string; tokenEndpoint: string; jwksUri: string; at: string } | null;
    /** Register this as the redirect URI. */
    redirectUri: string;
  };
  lastLoginAt: string | null;
  lastTest: { ok: boolean; at: string } | null;
  lastError: { message: string; at: string } | null;
  createdAt: string;
}

/** Missing settings that stop a connection from working (empty when it's ready to enable). */
export function ssoConnectionProblems(c: Pick<SsoConnection, 'protocol' | 'saml' | 'oidc'>): string[] {
  const out: string[] = [];
  if (c.protocol === 'saml') {
    if (!c.saml?.idpSsoUrl) out.push('the identity provider’s sign-in URL');
    if (!c.saml?.idpEntityId) out.push('the identity provider’s entity ID (issuer)');
    if (!c.saml?.certificates.length) out.push('the identity provider’s signing certificate');
  } else {
    if (!c.oidc?.issuer) out.push('the issuer URL');
    if (!c.oidc?.clientId) out.push('the client ID');
    if (!c.oidc?.clientSecret.set) out.push('the client secret');
    if (!c.oidc?.discovered) out.push('a successful discovery of the issuer');
  }
  return out;
}

export interface SsoDomain {
  id: string;
  domain: string;
  /** Publish as a TXT record on the domain. */
  record: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  lastCheckError: string | null;
  connectionId: string | null;
}

export interface ScimTokenInfo {
  id: string;
  label: string;
  /** First characters, to tell tokens apart. */
  prefix: string;
  createdAt: string;
  createdBy: string | null;
  lastUsedAt: string | null;
}

export interface ScimStatus {
  /** The SCIM base URL to give the identity provider. */
  baseUrl: string;
  tokens: ScimTokenInfo[];
  lastRequestAt: string | null;
  lastOperation: string | null;
  lastError: { message: string; at: string } | null;
  provisionedUsers: number;
  provisionedGroups: number;
}

/** Admin → Security → Single sign-on. */
export interface SsoAdminState {
  settings: SsoSettings;
  connections: SsoConnection[];
  domains: SsoDomain[];
  scim: ScimStatus;
}

export interface SsoSettingsPatch {
  enforcement?: SsoEnforcement;
  jitProvisioning?: boolean;
  trustIdpMfa?: boolean;
}

export interface SsoConnectionInput {
  name?: string;
  enabled?: boolean;
  attributeMap?: SsoAttributeMap;
  // SAML
  /** IdP metadata XML: fills entity ID, sign-in URL and certificates. */
  metadataXml?: string;
  idpEntityId?: string;
  idpSsoUrl?: string;
  idpBinding?: 'redirect' | 'post';
  /** PEM or base64 certificates; replaces the list. */
  idpCertificates?: string[];
  idpInitiated?: boolean;
  // OIDC
  issuer?: string;
  clientId?: string;
  /** Write-only; null clears it. */
  clientSecret?: string | null;
  scopes?: string;
}

/** What the test sign-in received (shown to the owner; nobody is signed in). */
export interface SsoTestResult {
  id: string;
  connectionId: string;
  ok: boolean;
  /** Why it failed, in plain words. */
  error: string | null;
  profile: SsoProfile | null;
  /** Every attribute / claim the identity provider sent. */
  attributes: Record<string, string | string[]>;
  /** Whether this person could sign in (domain verified, account state, JIT). */
  outcome: string | null;
  createdAt: string;
}

/** Sign-in page: does this email's domain use SSO? */
export interface SsoDiscovery {
  workspaceId: string;
  workspaceName: string;
  enforcement: SsoEnforcement;
  protocol: SsoProtocol;
}

// ---------------------------------------------------------------- SCIM

export const SCIM_SCHEMAS = {
  user: 'urn:ietf:params:scim:schemas:core:2.0:User',
  group: 'urn:ietf:params:scim:schemas:core:2.0:Group',
  enterpriseUser: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User',
  listResponse: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
  patchOp: 'urn:ietf:params:scim:api:messages:2.0:PatchOp',
  error: 'urn:ietf:params:scim:api:messages:2.0:Error',
  serviceProviderConfig: 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig',
  resourceType: 'urn:ietf:params:scim:schemas:core:2.0:ResourceType',
  schema: 'urn:ietf:params:scim:schemas:core:2.0:Schema',
} as const;

/** SCIM tokens start with this, so they're easy to recognise (and to scan for in leaks). */
export const SCIM_TOKEN_PREFIX = 'hds_';

/** The SCIM base URL for a workspace. */
export const scimBaseUrl = (apiUrl: string, workspaceId: string) => `${apiUrl.replace(/\/$/, '')}/scim/v2/${workspaceId}`;
