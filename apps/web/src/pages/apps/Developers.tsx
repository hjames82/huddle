import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { APP_EVENT_LIST, APP_EVENT_TYPES, SCOPE_LIST, SCOPES } from '@huddle/shared';
import { api, API_URL, errMsg } from '../../lib/api';
import { BrandMark } from '../../components/Brand';
import { CopyButton } from '../../components/apps/bits';

const BASE = `${API_URL || window.location.origin}/api/v1`;

function Code({ children }: { children: string }) {
  return (
    <div className="doc-code">
      <pre>{children}</pre>
      <CopyButton value={children} />
    </div>
  );
}

function Sec({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="doc-section">
      <h2>
        <a href={`#${id}`}>{title}</a>
      </h2>
      {children}
    </section>
  );
}

interface Op {
  name: string;
  summary: string;
  description: string;
  tag: string;
  write: boolean;
  schema: { properties?: Record<string, any>; required?: string[] };
  example?: Record<string, unknown>;
}

function curlFor(op: Op) {
  const body = op.example ?? Object.fromEntries((op.schema.required ?? []).map((k) => [k, `<${k}>`]));
  const json = JSON.stringify(body);
  return `curl -X POST ${BASE}/${op.name} \\\n  -H "Authorization: Bearer $HUDDLE_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${json}'`;
}

const VERIFY = `import crypto from 'node:crypto';

// Express: app.post('/huddle/events', express.raw({ type: '*/*' }), handler)
function verify(req, signingSecret) {
  const ts = Number(req.get('X-Huddle-Request-Timestamp'));
  if (Math.abs(Date.now() / 1000 - ts) > 5 * 60) return false; // replay window
  const base = \`v0:\${ts}:\${req.body.toString('utf8')}\`;
  const mine = 'v0=' + crypto.createHmac('sha256', signingSecret).update(base).digest('hex');
  const theirs = req.get('X-Huddle-Signature') ?? '';
  return mine.length === theirs.length && crypto.timingSafeEqual(Buffer.from(mine), Buffer.from(theirs));
}`;

const BLOCKS = `[
  { "type": "header", "text": "Deploy api to production?" },
  { "type": "section", "text": { "type": "mrkdwn", "text": "Requested by *ada* · build #412" },
    "accessory": { "type": "button", "actionId": "logs", "text": "View logs", "url": "https://ci.example.com/412" } },
  { "type": "divider" },
  { "type": "actions", "blockId": "decide", "elements": [
    { "type": "button", "actionId": "approve", "text": "Approve", "style": "primary", "value": "412" },
    { "type": "button", "actionId": "reject", "text": "Reject", "style": "danger", "value": "412" },
    { "type": "static_select", "actionId": "env", "placeholder": "Environment",
      "options": [{ "text": "Staging", "value": "stg" }, { "text": "Production", "value": "prod" }] }
  ] },
  { "type": "context", "elements": [{ "type": "mrkdwn", "text": "Expires in 30 minutes" }] }
]`;

/** /developers — a readable guide to the Huddle API, generated from /api/v1/openapi.json. */
export function DevelopersPage() {
  const [spec, setSpec] = useState<Record<string, any> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    api.openApiSpec().then(setSpec).catch((e) => setErr(errMsg(e)));
  }, []);
  const ops: Op[] = useMemo(() => {
    if (!spec) return [];
    return Object.entries(spec.paths as Record<string, any>).map(([path, p]) => {
      const post = p.post;
      return {
        name: path.slice(1),
        summary: post.summary,
        description: post.description,
        tag: post.tags?.[0] ?? '',
        write: !p.get,
        schema: post.requestBody?.content?.['application/json']?.schema ?? {},
        example: post.requestBody?.content?.['application/json']?.example,
      };
    });
  }, [spec]);
  const tags = [...new Set(ops.map((o) => o.tag))];
  const shown = ops.filter((o) => !filter || o.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="dev-docs">
      <header className="dev-head">
        <Link to="/" className="dev-brand">
          <BrandMark size={24} /> Huddle <span>Developers</span>
        </Link>
        <div className="grow" />
        <a className="btn sm" href={`${BASE}/openapi.json`} target="_blank" rel="noreferrer">
          OpenAPI 3.1
        </a>
      </header>
      <div className="dev-layout">
        <nav className="dev-nav" aria-label="Contents">
          <a href="#start">Quick start</a>
          <a href="#tokens">Tokens & scopes</a>
          <a href="#conventions">Requests & errors</a>
          <a href="#limits">Rate limits</a>
          <a href="#webhooks">Incoming webhooks</a>
          <a href="#events">Events API</a>
          <a href="#commands">Slash commands</a>
          <a href="#blocks">Blocks & buttons</a>
          <a href="#oauth">OAuth install</a>
          <a href="#methods">Methods</a>
          {tags.map((t) => (
            <a key={t} className="sub" href={`#m-${t}`}>
              {t}
            </a>
          ))}
        </nav>
        <main className="dev-main">
          <h1>Build on Huddle</h1>
          <p className="lead">
            Post updates, react to what happens in conversations, add slash commands and buttons. The API is a set of methods like <code>chat.postMessage</code> that take and return plain JSON.
          </p>

          <Sec id="start" title="Quick start">
            <ol>
              <li>
                In your workspace open <b>Apps → Build an app</b>. Pick the bot’s permissions, then <b>Install to workspace</b> and copy the bot token (<code>hdb_…</code>).
              </li>
              <li>Add the app to a channel: channel details → Integrations → Add an app.</li>
              <li>Post a message:</li>
            </ol>
            <Code>{`curl -X POST ${BASE}/chat.postMessage \\\n  -H "Authorization: Bearer $HUDDLE_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '{"channel":"<channel id>","text":"Hello from my app"}'`}</Code>
            <p>
              For your own scripts you don’t need an app: create a personal token in <b>Account & security → API tokens</b>. It acts as you.
            </p>
          </Sec>

          <Sec id="tokens" title="Tokens & scopes">
            <p>
              Send <code>Authorization: Bearer &lt;token&gt;</code>. <code>hdb_</code> tokens belong to an app’s bot in one workspace; <code>hdp_</code> tokens are personal, expire (7 days to 1 year) and act as
              the person who made them. Tokens are stored hashed — copy them when they’re shown. A token can never do more than its user: bots only see conversations they’re members of, personal tokens see what
              the person sees.
            </p>
            <table className="table doc-table">
              <tbody>
                {SCOPE_LIST.map((s) => (
                  <tr key={s}>
                    <td>
                      <code>{s}</code>
                    </td>
                    <td>{SCOPES[s]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Sec>

          <Sec id="conventions" title="Requests, responses & errors">
            <p>
              Call <code>POST {BASE}/&lt;method&gt;</code> with JSON (or form-encoded) arguments. Read-only methods also accept <code>GET</code> with query parameters. Every response has <code>ok</code>.
            </p>
            <Code>{`{ "ok": false, "error": "missing_scope", "message": "This token needs the chat:write scope", "needed": ["chat:write"] }`}</Code>
            <p>
              Lists return <code>responseMetadata.nextCursor</code>; pass it back as <code>cursor</code> until it’s empty. Send an <code>Idempotency-Key</code> header with writes (like{' '}
              <code>chat.postMessage</code>) so a retry never posts twice — the first answer is replayed for 24 hours.
            </p>
          </Sec>

          <Sec id="limits" title="Rate limits">
            <p>
              Limits are per token and per method, per minute: Tier 1 = 5, Tier 2 = 20, Tier 3 = 50, Tier 4 = 100. <code>chat.postMessage</code> allows 60 per minute per conversation, and each incoming webhook 60 per
              minute. Over the limit you get HTTP <code>429</code> with a <code>Retry-After</code> header (seconds).
            </p>
          </Sec>

          <Sec id="webhooks" title="Incoming webhooks">
            <p>
              With the <code>incoming-webhook</code> scope, people can create a secret URL for a channel (channel details → Integrations, or the app’s settings). Anyone with the URL can post there as the app.
            </p>
            <Code>{`curl -X POST -H 'Content-Type: application/json' \\\n  -d '{"text":"Build #412 passed","username":"CI","iconEmoji":"✅"}' \\\n  ${BASE}/webhooks/hdw_…`}</Code>
          </Sec>

          <Sec id="events" title="Events API">
            <p>
              Set a Request URL in the app’s Event subscriptions. Huddle first sends <code>{'{"type":"url_verification","challenge":"…"}'}</code>: answer with the challenge. Then every subscribed event arrives as{' '}
              <code>{'{"type":"event_callback","eventId","eventTime","workspaceId","appId","event":{…}}'}</code>. Answer with any 2xx within 3 seconds; otherwise Huddle retries after 1 and 4 minutes (3 attempts,
              with <code>X-Huddle-Retry-Num</code>). After 10 deliveries in a row fail every attempt, events are turned off and the app’s developers are told. The delivery log in the app’s settings shows the last 100
              requests and can redeliver.
            </p>
            <p>Every request to your app is signed. Check it before trusting the body:</p>
            <Code>{VERIFY}</Code>
            <table className="table doc-table">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Scope</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {APP_EVENT_LIST.map((e) => (
                  <tr key={e}>
                    <td>
                      <code>{e}</code>
                    </td>
                    <td>{APP_EVENT_TYPES[e].scope ? <code>{APP_EVENT_TYPES[e].scope}</code> : '—'}</td>
                    <td>{APP_EVENT_TYPES[e].description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Sec>

          <Sec id="commands" title="Slash commands">
            <p>
              Register commands in the app’s settings (needs the <code>commands</code> scope). They show in the <code>/</code> menu with your icon. Typing <code>/deploy api</code> POSTs a signed JSON payload to your
              URL:
            </p>
            <Code>{`{ "type": "slash_command", "command": "/deploy", "text": "api", "channelId": "…", "userId": "…",\n  "userName": "Ada", "responseUrl": "${BASE}/respond/hdr_…", "triggerId": "…" }`}</Code>
            <p>
              Answer within 3 seconds with <code>{'{"text":"…","responseType":"ephemeral" | "in_channel"}'}</code> (blocks allowed), or an empty 200 and answer later by POSTing the same shape to{' '}
              <code>responseUrl</code> (valid 30 minutes, up to 5 times).
            </p>
          </Sec>

          <Sec id="blocks" title="Blocks & buttons">
            <p>
              Messages from apps can carry <code>blocks</code>: <code>header</code>, <code>section</code> (markdown text, fields, a button or image accessory), <code>actions</code> (buttons and{' '}
              <code>static_select</code>), <code>context</code>, <code>divider</code> and <code>image</code> (https only). Up to 50 blocks. <code>text</code> is always required: it’s the fallback for notifications and
              search. Slack-style snake_case keys work too.
            </p>
            <Code>{BLOCKS}</Code>
            <p>
              A click POSTs a signed <code>block_actions</code> payload to your Interactivity URL with the message, the action (<code>actionId</code>, <code>value</code> / <code>selectedOption</code>) and a{' '}
              <code>responseUrl</code>. Answer with <code>{'{"replaceOriginal":true,"text":"…","blocks":[…]}'}</code> to update the message, <code>{'{"deleteOriginal":true}'}</code> to remove it, or call{' '}
              <code>chat.update</code>.
            </p>
          </Sec>

          <Sec id="oauth" title="OAuth install (for other workspaces)">
            <p>Add redirect URLs and turn on distribution in the app’s settings. Then send people to:</p>
            <Code>{`${window.location.origin}/oauth/authorize?clientId=<client id>&scope=chat:write%20channels:read&redirectUri=<redirect url>&state=<random>`}</Code>
            <p>
              They pick a workspace and allow it (admins may need to approve). Huddle redirects to your URL (exact match) with <code>code</code> and your <code>state</code> — check the state. Exchange the code
              (single use, 10 minutes):
            </p>
            <Code>{`curl -X POST ${API_URL || window.location.origin}/api/oauth/token \\\n  -d client_id=<client id> -d client_secret=<client secret> \\\n  -d code=<code> -d redirect_uri=<redirect url> -d grant_type=authorization_code`}</Code>
            <Code>{`{ "ok": true, "accessToken": "hdb_…", "tokenType": "bot", "scope": "chat:write,channels:read", "botUserId": "…", "workspace": { "id": "…", "name": "Acme" } }`}</Code>
          </Sec>

          <Sec id="methods" title="Methods">
            <input className="input" type="search" placeholder="Filter methods" aria-label="Filter methods" value={filter} onChange={(e) => setFilter(e.target.value)} />
            {err && <div className="error-box">{err}</div>}
            {!spec && !err && <p className="muted">Loading…</p>}
            {tags.map((t) => {
              const list = shown.filter((o) => o.tag === t);
              if (!list.length) return null;
              return (
                <div key={t} id={`m-${t}`} className="doc-tag">
                  <h3>{t}</h3>
                  {list.map((o) => (
                    <article key={o.name} id={o.name} className="doc-method">
                      <h4>
                        <code>{o.name}</code> {o.write ? <span className="tag">POST</span> : <span className="tag">GET · POST</span>}
                      </h4>
                      <p>{o.summary}</p>
                      <p className="muted small">{o.description}</p>
                      {o.schema.properties && Object.keys(o.schema.properties).length > 0 && (
                        <table className="table doc-table">
                          <thead>
                            <tr>
                              <th>Argument</th>
                              <th>Type</th>
                              <th />
                            </tr>
                          </thead>
                          <tbody>
                            {Object.entries(o.schema.properties).map(([k, v]) => (
                              <tr key={k}>
                                <td>
                                  <code>{k}</code>
                                </td>
                                <td>
                                  {v.type ?? 'any'}
                                  {v.format ? ` (${v.format})` : ''}
                                  {v.default !== undefined ? ` · default ${JSON.stringify(v.default)}` : ''}
                                </td>
                                <td>{o.schema.required?.includes(k) ? <span className="tag">required</span> : <span className="muted small">optional</span>}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                      <Code>{curlFor(o)}</Code>
                    </article>
                  ))}
                </div>
              );
            })}
          </Sec>
        </main>
      </div>
    </div>
  );
}
