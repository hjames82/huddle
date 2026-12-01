import { render } from './layout';

/** Transactional emails. Each returns a ready-to-send Mail (subject, text and HTML). */

export function inviteEmail(o: { to: string; workspaceName: string; inviterName: string; url: string; role: string }) {
  return render({
    to: o.to,
    subject: `${o.inviterName} invited you to ${o.workspaceName} on Broken`,
    heading: `Join ${o.workspaceName} on Broken`,
    paragraphs: [
      `${o.inviterName} invited you to join the ${o.workspaceName} workspace${o.role === 'guest' ? ' as a guest' : o.role === 'admin' ? ' as an admin' : ''}.`,
      'Broken is where the team talks: channels, direct messages and threads.',
    ],
    button: { label: 'Accept invite', url: o.url },
    footer: 'This invite expires in 14 days. If you weren’t expecting it, you can ignore this email.',
  });
}

export function verifyEmail(o: { to: string; name: string; url: string; change?: boolean }) {
  return render({
    to: o.to,
    subject: o.change ? 'Confirm your new email address' : 'Confirm your email address',
    heading: o.change ? 'Confirm your new email address' : 'Confirm your email address',
    paragraphs: [
      `Hi ${o.name},`,
      o.change
        ? 'You asked to change the email address on your Broken account to this one. Confirm it to finish the change.'
        : 'Confirm this is your email address so your workspaces know it’s really you.',
    ],
    button: { label: 'Confirm email', url: o.url },
    footer: 'This link expires in 24 hours. If you didn’t ask for this, you can ignore this email.',
  });
}

export function emailChangedNotice(o: { to: string; name: string; newEmail: string }) {
  return render({
    to: o.to,
    subject: 'Your Broken email address was changed',
    heading: 'Your email address was changed',
    paragraphs: [
      `Hi ${o.name},`,
      `The email address on your Broken account is now ${o.newEmail}. You’ll sign in with that address from now on.`,
      'If you didn’t make this change, reset your password right away and contact your workspace admin.',
    ],
  });
}

export function resetPasswordEmail(o: { to: string; name: string; url: string }) {
  return render({
    to: o.to,
    subject: 'Reset your Broken password',
    heading: 'Reset your password',
    paragraphs: [`Hi ${o.name},`, 'Someone (hopefully you) asked to reset the password for your Broken account.'],
    button: { label: 'Choose a new password', url: o.url },
    footer: 'This link works once and expires in 1 hour. If you didn’t ask for it, ignore this email — your password stays the same.',
  });
}

export function passwordChangedNotice(o: { to: string; name: string }) {
  return render({
    to: o.to,
    subject: 'Your Broken password was changed',
    heading: 'Your password was changed',
    paragraphs: [
      `Hi ${o.name},`,
      'The password for your Broken account was just changed, and your other devices were signed out.',
      'If this wasn’t you, reset your password right away.',
    ],
  });
}
