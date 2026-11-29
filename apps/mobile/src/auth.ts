import { Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { api } from './api';

/** Shown in "Your sessions" so people can tell their devices apart. */
export function deviceLabel(): string | undefined {
  if (Platform.OS === 'ios') return `Huddle for iOS${Platform.isPad ? ' · iPad' : ''}`;
  if (Platform.OS === 'android') return 'Huddle for Android';
  return undefined; // web: the server describes the browser from its user agent
}

export type GoogleResult = { code: string } | { error: string } | null;

/**
 * Google sign-in: open the server's OAuth start URL in an auth session; the server's callback
 * sends the browser back to `huddle://auth?code=…` (or `?error=…`). null = the person closed it.
 */
export async function signInWithGoogle(): Promise<GoogleResult> {
  const redirect = Linking.createURL('auth');
  const res = await WebBrowser.openAuthSessionAsync(api.googleSignInUrl({ platform: 'mobile', redirect }), redirect);
  if (res.type !== 'success') return null;
  const { queryParams } = Linking.parse(res.url);
  const code = typeof queryParams?.code === 'string' ? queryParams.code : null;
  const error = typeof queryParams?.error === 'string' ? queryParams.error : null;
  if (code) return { code };
  return { error: error ?? 'Google sign-in failed. Please try again.' };
}
