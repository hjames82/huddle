import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { api } from './api';
import type { GoogleResult } from './auth';

/**
 * sso: sign in with a workspace's identity provider (SAML or OpenID Connect) in an auth session,
 * like Google: the server sends the browser back to `huddle://auth?code=…` (or `?error=…`), and
 * the code is traded with api.exchangeLoginCode. null = the person closed the browser.
 */
export async function signInWithSso(o: { email?: string; workspaceId?: string }): Promise<GoogleResult> {
  const redirect = Linking.createURL('auth');
  const res = await WebBrowser.openAuthSessionAsync(api.ssoSignInUrl({ ...o, platform: 'mobile', redirect }), redirect);
  if (res.type !== 'success') return null;
  const { queryParams } = Linking.parse(res.url);
  const code = typeof queryParams?.code === 'string' ? queryParams.code : null;
  const error = typeof queryParams?.error === 'string' ? queryParams.error : null;
  if (code) return { code };
  return { error: error ?? 'Single sign-on didn’t finish. Please try again.' };
}
