import { Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { api } from './api';
import * as AppleAuthentication from 'expo-apple-authentication';
import type { LinkableProvider, LoginResult } from '@huddle/shared';

/** Shown in "Your sessions" so people can tell their devices apart. */
export function deviceLabel(): string | undefined {
  if (Platform.OS === 'ios') return `Broken for iOS${Platform.isPad ? ' · iPad' : ''}`;
  if (Platform.OS === 'android') return 'Broken for Android';
  return undefined; // web: the server describes the browser from its user agent
}

export type GoogleResult = { code: string } | { error: string } | null;

/**
 * Google sign-in: open the server's OAuth start URL in an auth session; the server's callback
 * sends the browser back to `huddle://auth?code=…` (or `?error=…`). null = the person closed it.
 */
export async function signInWithGoogle(inviteToken?: string): Promise<GoogleResult> {
  const redirect = Linking.createURL('auth');
  const url = api.googleSignInUrl({ platform: 'mobile', redirect }) + (inviteToken ? `&invite=${encodeURIComponent(inviteToken)}` : ''); // polish: invite-only sign-up
  const res = await WebBrowser.openAuthSessionAsync(url, redirect);
  if (res.type !== 'success') return null;
  const { queryParams } = Linking.parse(res.url);
  const code = typeof queryParams?.code === 'string' ? queryParams.code : null;
  const error = typeof queryParams?.error === 'string' ? queryParams.error : null;
  if (code) return { code };
  return { error: error ?? 'Google sign-in failed. Please try again.' };
}

// ---------------------------------------------------------------- signin: Apple, email link, linking


/** Native Sign in with Apple is offered on iOS devices that support it (iOS 13+). */
export async function nativeAppleAvailable(): Promise<boolean> {
  if (Platform.OS !== 'ios') return false;
  return AppleAuthentication.isAvailableAsync().catch(() => false);
}

/** The system Apple sheet → identity token (with a single-use server nonce). null = cancelled. */
async function appleCredential() {
  const { nonce } = await api.appleNonce();
  try {
    const c = await AppleAuthentication.signInAsync({
      requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME, AppleAuthentication.AppleAuthenticationScope.EMAIL],
      nonce,
    });
    if (!c.identityToken) throw new Error('Apple didn’t return an identity token. Please try again.');
    return { identityToken: c.identityToken, authorizationCode: c.authorizationCode, fullName: c.fullName, nonce };
  } catch (e: any) {
    if (e?.code === 'ERR_REQUEST_CANCELED') return null;
    throw e;
  }
}

/** iOS: native Sign in with Apple. Resolves to the sign-in result, or null when cancelled. */
export async function signInWithAppleNative(inviteToken?: string): Promise<LoginResult | null> {
  const c = await appleCredential();
  if (!c) return null;
  return api.appleNativeSignIn({
    identityToken: c.identityToken,
    nonce: c.nonce,
    authorizationCode: c.authorizationCode,
    fullName: c.fullName ? { givenName: c.fullName.givenName, familyName: c.fullName.familyName } : null,
    device: deviceLabel(),
    inviteToken,
  });
}

/** iOS: link Apple to the signed-in account with the native sheet. false = cancelled. */
export async function linkAppleNative(password?: string): Promise<boolean> {
  const c = await appleCredential();
  if (!c) return false;
  await api.appleNativeLink({ identityToken: c.identityToken, nonce: c.nonce, password });
  return true;
}

/** Android & others: Apple's web sign-in in an auth session, back via huddle://auth?code=… */
export async function signInWithAppleWeb(inviteToken?: string): Promise<GoogleResult> {
  const redirect = Linking.createURL('auth');
  const res = await WebBrowser.openAuthSessionAsync(api.appleSignInUrl({ platform: 'mobile', redirect, inviteToken }), redirect);
  if (res.type !== 'success') return null;
  const { queryParams } = Linking.parse(res.url);
  const code = typeof queryParams?.code === 'string' ? queryParams.code : null;
  const error = typeof queryParams?.error === 'string' ? queryParams.error : null;
  if (code) return { code };
  return { error: error ?? 'Apple sign-in failed. Please try again.' };
}

/** Link Google (or Apple's web flow) to the signed-in account in an auth session. true = linked, null = cancelled. */
export async function linkProviderInBrowser(provider: LinkableProvider, password?: string): Promise<true | null> {
  const redirect = Linking.createURL('auth');
  const { url } = await api.startLinkProvider(provider, { platform: 'mobile', redirect, password });
  const res = await WebBrowser.openAuthSessionAsync(url, redirect);
  if (res.type !== 'success') return null;
  const { queryParams } = Linking.parse(res.url);
  if (queryParams?.linked) return true;
  throw new Error(typeof queryParams?.error === 'string' ? queryParams.error : 'Linking didn’t finish. Please try again.');
}
