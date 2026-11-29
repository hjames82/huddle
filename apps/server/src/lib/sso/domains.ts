import { Resolver } from 'node:dns/promises';
import { domainVerificationRecord } from '@huddle/shared';

/**
 * sso: domain verification. The owner publishes `huddle-verification=<token>` as a TXT record on
 * the domain; we look it up server-side. SSO_DNS_SERVERS (comma-separated, e.g. "1.1.1.1" or
 * "127.0.0.1:5353") uses those resolvers instead of the system's — handy behind split-horizon
 * DNS, and for local testing.
 */

export type TxtResolver = (domain: string) => Promise<string[][]>;

function systemResolver(): TxtResolver {
  const servers = (process.env.SSO_DNS_SERVERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const r = new Resolver({ timeout: 5000, tries: 2 });
  if (servers.length) r.setServers(servers);
  return (d) => r.resolveTxt(d);
}

let resolver: TxtResolver | null = null;
/** Tests: swap the DNS lookup (null restores the real one). */
export function setTxtResolver(r: TxtResolver | null) {
  resolver = r;
}

export type DomainCheck = { ok: true } | { ok: false; error: string };

export async function checkDomainTxt(domain: string, token: string): Promise<DomainCheck> {
  const want = domainVerificationRecord(token);
  let records: string[][];
  try {
    records = await (resolver ?? systemResolver())(domain);
  } catch (e: any) {
    const code = e?.code as string | undefined;
    if (code === 'ENODATA' || code === 'ENOTFOUND') return { ok: false, error: `No TXT records were found for ${domain} yet. DNS changes can take a while to show up.` };
    return { ok: false, error: `The DNS lookup for ${domain} failed (${code ?? 'error'}). Try again in a few minutes.` };
  }
  // A TXT record may be split into several strings; join them as resolvers do.
  const values = records.map((parts) => parts.join('').trim());
  if (values.includes(want)) return { ok: true };
  return { ok: false, error: `${domain} has TXT records, but none is ${want}` };
}
