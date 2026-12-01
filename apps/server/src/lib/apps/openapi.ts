import { APP_EVENT_TYPES, SCOPES } from '@huddle/shared';
import { config } from '../../config';
import { METHODS, type MethodDef } from './api';
import { TIER_LIMITS } from './ratelimit';

/** OpenAPI 3.1 document for /api/v1, generated from the method table (lib/apps/api.ts). */

type Json = Record<string, unknown>;

function schemaOf(t: any): { schema: Json; required: boolean } {
  const d = t?._def ?? {};
  switch (d.typeName) {
    case 'ZodOptional':
      return { schema: schemaOf(d.innerType).schema, required: false };
    case 'ZodDefault': {
      const s = schemaOf(d.innerType).schema;
      return { schema: { ...s, default: d.defaultValue() }, required: false };
    }
    case 'ZodEffects':
      return schemaOf(d.schema);
    case 'ZodString': {
      const s: Json = { type: 'string' };
      for (const c of d.checks ?? []) {
        if (c.kind === 'uuid') s.format = 'uuid';
        if (c.kind === 'email') s.format = 'email';
        if (c.kind === 'min') s.minLength = c.value;
        if (c.kind === 'max') s.maxLength = c.value;
      }
      return { schema: s, required: true };
    }
    case 'ZodNumber': {
      const s: Json = { type: 'integer' };
      for (const c of d.checks ?? []) {
        if (c.kind === 'min') s.minimum = c.value;
        if (c.kind === 'max') s.maximum = c.value;
      }
      return { schema: s, required: true };
    }
    case 'ZodBoolean':
      return { schema: { type: 'boolean' }, required: true };
    case 'ZodArray':
      return { schema: { type: 'array', items: schemaOf(d.type).schema, description: 'An array, or a comma-separated string' }, required: true };
    case 'ZodObject': {
      const props: Json = {};
      const req: string[] = [];
      for (const [k, v] of Object.entries(d.shape())) {
        const s = schemaOf(v);
        props[k] = s.schema;
        if (s.required) req.push(k);
      }
      return { schema: { type: 'object', properties: props, ...(req.length ? { required: req } : {}) }, required: true };
    }
    default:
      return { schema: {}, required: false };
  }
}

const errorSchema = {
  type: 'object',
  required: ['ok', 'error'],
  properties: { ok: { const: false }, error: { type: 'string', examples: ['missing_scope', 'channel_not_found', 'ratelimited'] }, message: { type: 'string' } },
};

function operation(m: MethodDef) {
  const body = schemaOf(m.params).schema;
  const tier = m.tier === 'post' ? `${TIER_LIMITS.post}/min per conversation` : `Tier ${m.tier} (${TIER_LIMITS[m.tier]}/min)`;
  return {
    operationId: m.name.replace(/\./g, '_'),
    summary: m.summary,
    description: `Scopes: ${m.scopes.length ? m.scopes.join(', ') : 'none'}. Rate limit: ${tier}.${m.bots === false ? ' Personal tokens only.' : ''}`,
    tags: [m.name.split('.')[0]],
    'x-huddle-scopes': m.scopes,
    'x-huddle-tier': m.tier,
    requestBody: { required: false, content: { 'application/json': { schema: body, ...(m.example ? { example: m.example } : {}) }, 'application/x-www-form-urlencoded': { schema: body } } },
    responses: {
      '200': { description: 'OK', content: { 'application/json': { schema: { type: 'object', required: ['ok'], properties: { ok: { const: true } }, additionalProperties: true } } } },
      '400': { description: 'Invalid arguments', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '401': { description: 'Missing, invalid, expired or revoked token', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '403': { description: 'Missing scope, or not allowed', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '404': { description: 'Not found (or not visible to this token)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '429': { description: 'Rate limited; see Retry-After', headers: { 'Retry-After': { schema: { type: 'integer' } } }, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    },
  };
}

let cached: Json | null = null;

export function openApiDocument(): Json {
  if (cached) return cached;
  const paths: Json = {};
  for (const m of METHODS) {
    const op = operation(m);
    const body = schemaOf(m.params).schema as { properties?: Json; required?: string[] };
    const parameters = Object.entries(body.properties ?? {}).map(([name, schema]) => ({ name, in: 'query', schema, required: !!body.required?.includes(name) }));
    const { requestBody: _rb, ...get } = op;
    paths[`/${m.name}`] = { post: op, ...(m.write ? {} : { get: { ...get, operationId: `${op.operationId}_get`, parameters } }) };
  }
  cached = {
    openapi: '3.1.0',
    info: {
      title: 'Broken Web API',
      version: '1.0.0',
      description:
        'Slack-style methods with plain JSON. Authenticate with `Authorization: Bearer <token>` (bot tokens start with hdb_, personal tokens with hdp_). Every response has `ok`; errors add `error` (a stable code) and `message`. Lists page with `cursor` → `responseMetadata.nextCursor` (empty when done).',
    },
    servers: [{ url: `${config.apiPublicUrl}/api/v1` }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'hdb_… (bot) or hdp_… (personal) token' } },
      schemas: { Error: errorSchema },
    },
    paths,
    'x-huddle-scopes': SCOPES,
    'x-huddle-events': Object.fromEntries(Object.entries(APP_EVENT_TYPES).map(([k, v]) => [k, v])),
  };
  return cached;
}
