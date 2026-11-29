import { ssoAccessProblem, workspaceAccessProblem, type AccessProblem, type Role, type SsoEnforcement, type SsoPolicy, type WorkspaceSettings } from '@huddle/shared';
import { one } from '../../db';
import type { AuthContext } from '../auth';

/**
 * sso: who may use a workspace, combining
 *  - the SSO enforcement policy (optional / required for members / required for everyone);
 *  - the workspace's allowed sign-in methods and 2FA policy (auth), where a session from this
 *    workspace's own identity provider always counts as allowed, and counts as two-factor when
 *    the workspace trusts the provider's MFA.
 * Used by resolveTenant (every /api/w/:wid request) and GET /workspaces/:wid/access.
 */

export async function ssoPolicy(workspaceId: string): Promise<SsoPolicy | null> {
  const r = await one<{ enforcement: SsoEnforcement; trust_idp_mfa: boolean }>(
    `SELECT enforcement, trust_idp_mfa FROM sso_settings WHERE workspace_id=$1`,
    [workspaceId],
  ).catch(() => null);
  return r ? { enforcement: r.enforcement, trustIdpMfa: r.trust_idp_mfa } : null;
}

export async function workspaceAccessFor(
  workspaceId: string,
  workspaceName: string,
  role: Role,
  settings: WorkspaceSettings,
  auth: AuthContext,
): Promise<AccessProblem | null> {
  if (auth.method === 'internal') return null;
  const policy = await ssoPolicy(workspaceId);
  const enforced = ssoAccessProblem(policy, workspaceId, role, auth, workspaceName);
  if (enforced) return enforced;
  const ownSso = auth.method === 'sso' && auth.ssoWorkspaceId === workspaceId;
  const s = ownSso && !settings.allowedSignInMethods.includes('sso') ? { ...settings, allowedSignInMethods: [...settings.allowedSignInMethods, 'sso' as const] } : settings;
  const twoFactorEnabled = auth.twoFactorEnabled || (ownSso && !!auth.ssoMfa && !!policy?.trustIdpMfa);
  return workspaceAccessProblem(s, { method: auth.method, twoFactorEnabled });
}
