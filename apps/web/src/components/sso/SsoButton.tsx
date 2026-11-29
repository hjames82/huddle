import { Icon } from '../ui/Icon';

/** sso: "Continue with SSO" — a link to the server's SSO start URL (the identity provider takes over). */
export function SsoButton({ href, label = 'Continue with SSO', primary = true }: { href: string; label?: string; primary?: boolean }) {
  return (
    <a className={`btn block sso-btn ${primary ? 'primary' : ''}`} href={href}>
      <Icon name="shield" size={16} />
      <span>{label}</span>
    </a>
  );
}
