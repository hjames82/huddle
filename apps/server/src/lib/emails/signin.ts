import { EMAIL_SIGNIN_TTL_MINUTES } from '@huddle/shared';
import { render } from './layout';

/** signin: passwordless sign-in emails (magic link + 6-digit code). */

export function emailSignInEmail(o: { to: string; name: string | null; url: string; code: string; appUrl?: string | null; newAccount: boolean }) {
  return render({
    to: o.to,
    subject: `${o.code} is your Huddle sign-in code`,
    heading: o.newAccount ? 'Finish creating your Huddle account' : 'Sign in to Huddle',
    paragraphs: [
      o.name ? `Hi ${o.name},` : 'Hi,',
      o.newAccount
        ? 'Use this code or the button below to create your Huddle account with this email address.'
        : 'Use this code or the button below to sign in. No password needed.',
    ],
    code: { label: 'Your sign-in code', value: o.code },
    button: { label: o.newAccount ? 'Create my account' : 'Sign in to Huddle', url: o.url },
    secondary: o.appUrl ? { label: 'On your phone? Open it in the Huddle app', url: o.appUrl } : undefined,
    footer: `The code and link work once and expire in ${EMAIL_SIGNIN_TTL_MINUTES} minutes. Asking again replaces them. If you didn’t ask to sign in, ignore this email — nobody can get in without it.`,
  });
}

/** Sent instead when someone asks for a sign-in link but can't have an account here (invite-only server). */
export function emailSignInNoAccountEmail(o: { to: string }) {
  return render({
    to: o.to,
    subject: 'Signing in to Huddle',
    heading: 'There’s no Huddle account for this address',
    paragraphs: [
      'Someone (hopefully you) asked for a sign-in link for this email address, but there’s no Huddle account for it, and sign-up on this server is by invitation only.',
      'Ask a workspace admin to invite this address, then try again. If you sign in with a different address, use that one.',
    ],
    footer: 'If you didn’t ask for this, you can ignore this email.',
  });
}
