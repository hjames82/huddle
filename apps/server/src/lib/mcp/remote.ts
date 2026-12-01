import dns from 'node:dns/promises';
import net from 'node:net';
import type { RemoteMcpServer } from '@huddle/shared';
import { q } from '../../db';
import { isBlockedIp } from '../unfurl';
import { clearWorkspaceSecret, getWorkspaceSecret, setWorkspaceSecret, workspaceSecretStatus } from '../secrets';

/**
 * Remote MCP servers an admin connects for "Ask Broken AI" (Admin → AI → Connected tools).
 * Claude's MCP connector makes the connection from Anthropic's side; we still only accept URLs
 * that are plainly public:
 *   https only, no credentials in the URL, port 443 (or 8443), no IP literals or host names that
 *   are local/internal, and every address the host resolves to must be public (the same ranges
 *   the link-preview guard blocks: private, loopback, link-local, CGNAT, metadata, …).
 * The bearer token is stored encrypted in workspace_secrets and never returned.
 */

export const tokenKey = (id: string) => `mcp.server:${id}.token`;

export class RemoteUrlError extends Error {}

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home', '.corp', '.intranet', '.private', '.localdomain', '.home.arpa'];

type Lookup = (host: string) => Promise<string[]>;
let lookup: Lookup = async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Tests only: resolve host names without the network. */
export function setRemoteMcpLookup(fn: Lookup | null) {
  lookup = fn ?? (async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address));
}

/** Syntax checks (no DNS). Returns the normalised URL. */
export function checkRemoteUrlSyntax(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new RemoteUrlError('That is not a valid URL');
  }
  if (u.protocol !== 'https:') throw new RemoteUrlError('Use an https:// URL');
  if (u.username || u.password) throw new RemoteUrlError('Remove the user name and password from the URL (use the token field)');
  if (u.hash) throw new RemoteUrlError('Remove the #fragment');
  if (u.port && u.port !== '443' && u.port !== '8443') throw new RemoteUrlError('Use the standard https port');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (net.isIP(host)) throw new RemoteUrlError('Use a host name, not an IP address');
  if (!host.includes('.') || host === 'localhost' || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) throw new RemoteUrlError('That host is not public');
  return u;
}

/** APP_URL_ALLOW_HOSTS (see lib/apps/http.ts) also skips the DNS check here, e.g. for a server on the same private network. */
const allowListed = (host: string) =>
  (process.env.APP_URL_ALLOW_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .includes(host.toLowerCase());

/** Full check: syntax, then every resolved address must be public. */
export async function checkRemoteUrl(raw: string): Promise<URL> {
  const u = checkRemoteUrlSyntax(raw);
  if (allowListed(u.hostname)) return u;
  let addrs: string[];
  try {
    addrs = await lookup(u.hostname);
  } catch {
    throw new RemoteUrlError(`Could not find ${u.hostname}`);
  }
  if (!addrs.length || addrs.some((a) => isBlockedIp(a))) throw new RemoteUrlError('That host points to a private or internal address');
  return u;
}

export async function toRemoteServer(r: any): Promise<RemoteMcpServer> {
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    description: r.description,
    allowedTools: r.allowed_tools ?? null,
    enabled: r.enabled,
    token: await workspaceSecretStatus(r.workspace_id, tokenKey(r.id)),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listRemoteServers(wid: string): Promise<RemoteMcpServer[]> {
  const rows = await q(`SELECT * FROM ai_mcp_servers WHERE workspace_id=$1 ORDER BY name`, [wid]);
  return Promise.all(rows.map(toRemoteServer));
}

export const setRemoteToken = (wid: string, id: string, token: string | null, by: string) =>
  token ? setWorkspaceSecret(wid, tokenKey(id), token, by) : clearWorkspaceSecret(wid, tokenKey(id));

export interface ConnectorServer {
  name: string;
  url: string;
  description: string;
  token: string | null;
  allowedTools: string[] | null;
}

/** Enabled servers with their decrypted tokens, for one assistant request (server-side only). */
export async function connectorServers(wid: string): Promise<ConnectorServer[]> {
  const rows = await q(`SELECT * FROM ai_mcp_servers WHERE workspace_id=$1 AND enabled ORDER BY name`, [wid]);
  const out: ConnectorServer[] = [];
  for (const r of rows) {
    // Re-check the URL syntax in case rules got stricter since it was saved.
    try {
      checkRemoteUrlSyntax(r.url);
    } catch {
      continue;
    }
    if (Array.isArray(r.allowed_tools) && r.allowed_tools.length === 0) continue; // nothing allowed
    out.push({ name: r.name, url: r.url, description: r.description, token: await getWorkspaceSecret(wid, tokenKey(r.id)), allowedTools: r.allowed_tools ?? null });
  }
  return out;
}
