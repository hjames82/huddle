/**
 * workflows: Workflow Builder — shared model, validation, templates, variables, schedules.
 *
 * A workflow is a trigger plus an ordered list of steps. `branch` and `approval` steps hold two
 * nested lists (`then` / `else`). People edit a draft; publishing snapshots it as a new version,
 * and runs use the snapshot they started with. Values in steps are templates: `{{trigger.user}}`,
 * `{{steps.<stepId>.<output>}}`, `{{workflow.name}}`.
 *
 * Only type imports from ./types here — types.ts imports DEFAULT_WORKFLOWS_SETTINGS from this file.
 */
import type { AppEventType } from './apps';
import { isValidTimeZone } from './commands';
import type { Audience, Role, WorkspaceSettings } from './types';

// ---------------------------------------------------------------- settings & permissions

export interface WorkflowsSettings {
  /** Who may build (create, edit, publish) workflows. Guests never can. */
  whoCanCreateWorkflows: Audience;
  /** IANA time zone used by scheduled triggers unless a trigger names its own. */
  workflowsTimezone: string;
}

declare module './types' {
  interface WorkspaceSettings extends WorkflowsSettings {}
}

export const DEFAULT_WORKFLOWS_SETTINGS: WorkflowsSettings = {
  whoCanCreateWorkflows: 'everyone',
  workflowsTimezone: 'UTC',
};

const admin = (r: Role) => r === 'owner' || r === 'admin';

export function canCreateWorkflows(role: Role, s: Pick<WorkspaceSettings, 'whoCanCreateWorkflows'>): boolean {
  if (role === 'guest') return false;
  return admin(role) || (s.whoCanCreateWorkflows ?? 'everyone') === 'everyone';
}

/** Edit = owner, collaborators or admins — and the workspace must still let them build workflows. */
export function canEditWorkflow(
  role: Role,
  userId: string,
  w: { ownerId: string | null; collaboratorIds: string[] },
  s: Pick<WorkspaceSettings, 'whoCanCreateWorkflows'>,
): boolean {
  if (!canCreateWorkflows(role, s)) return false;
  return admin(role) || w.ownerId === userId || w.collaboratorIds.includes(userId);
}

// ---------------------------------------------------------------- limits

export const WORKFLOW_LIMITS = {
  /** Steps executed in one run (including inside branches). */
  maxStepsPerRun: 60,
  /** Steps in a definition (all levels). */
  maxSteps: 40,
  /** Runs started per workflow per minute (beyond that triggers are dropped; webhooks get 429). */
  maxRunsPerMinute: 30,
  /** A workflow started by another workflow's action may itself start at most this deep. */
  maxDepth: 3,
  maxDelayDays: 30,
  maxFormFields: 20,
  maxTextLength: 4000,
  maxRegexLength: 200,
  /** Attempts for an HTTP request step (network error, timeout, 429 or 5xx are retried). */
  httpAttempts: 3,
  httpTimeoutMs: 10_000,
  workflowsPerWorkspace: 500,
} as const;

/** Retry delay before HTTP attempt n+1 (n = attempts made so far). */
export const httpRetryDelayMs = (attempts: number) => (attempts <= 1 ? 30_000 : 120_000);

// ---------------------------------------------------------------- triggers

export type WorkflowTriggerType = 'shortcut' | 'member_joined' | 'reaction_added' | 'message_posted' | 'schedule' | 'webhook' | 'app_event';

export type ScheduleFrequency = 'daily' | 'weekdays' | 'weekly' | 'monthly';
export interface WorkflowSchedule {
  frequency: ScheduleFrequency;
  /** "HH:MM", 24h, in the time zone. */
  time: string;
  /** weekly: 0 = Sunday … 6 = Saturday. */
  weekday?: number;
  /** monthly: 1–31 (clamped to the month's last day). */
  dayOfMonth?: number;
  /** Override the workspace's workflow time zone. */
  timezone?: string | null;
}

export type WebhookVarType = 'text' | 'number' | 'boolean' | 'user';
export interface WebhookVariable {
  name: string;
  type: WebhookVarType;
  required?: boolean;
}

export interface MessageMatch {
  mode: 'contains' | 'equals' | 'starts_with' | 'regex';
  pattern: string;
  caseSensitive?: boolean;
}

export interface WorkflowTrigger {
  type: WorkflowTriggerType;
  /** The channel the trigger listens in (shortcut: optional — empty = every channel it's added to). */
  channelId?: string | null;
  /** shortcut: the name in the ⚡ menu (defaults to the workflow name). */
  label?: string;
  /** reaction_added: the emoji (as stored on reactions, e.g. "👀" or ":party:"). */
  emoji?: string;
  match?: MessageMatch;
  schedule?: WorkflowSchedule;
  variables?: WebhookVariable[];
  eventType?: AppEventType;
}

export const TRIGGER_INFO: Record<WorkflowTriggerType, { label: string; description: string; inChannel: boolean }> = {
  shortcut: { label: 'From a shortcut', description: 'Someone starts it from ⚡ Workflows in a channel', inChannel: true },
  member_joined: { label: 'When someone joins a channel', description: 'A person joins (or is added to) a channel', inChannel: true },
  reaction_added: { label: 'When an emoji reaction is added', description: 'Someone reacts with a chosen emoji in a channel', inChannel: true },
  message_posted: { label: 'When a message matches', description: 'A message posted in a channel contains a keyword or matches a pattern', inChannel: true },
  schedule: { label: 'On a schedule', description: 'Daily, on weekdays, weekly or monthly at a set time', inChannel: false },
  webhook: { label: 'From a webhook', description: 'Another tool (Zapier, Make, n8n, a script) sends JSON to a secret URL', inChannel: false },
  app_event: { label: 'When an event happens', description: 'Any Events API event (channel created, file shared, pin added…)', inChannel: false },
};

/** Event types a workflow can listen to (app_mention is per app, so it's left out). */
export const WORKFLOW_EVENT_TYPES = [
  'message.channels',
  'message.groups',
  'reaction_added',
  'reaction_removed',
  'channel_created',
  'channel_archive',
  'channel_unarchive',
  'channel_rename',
  'member_joined_channel',
  'member_left_channel',
  'user_change',
  'file_shared',
  'pin_added',
  'pin_removed',
] as const satisfies readonly AppEventType[];

// ---------------------------------------------------------------- steps

export type FormFieldType = 'short_text' | 'long_text' | 'select' | 'multi_select' | 'user' | 'channel' | 'date' | 'number';
export interface FormField {
  id: string;
  label: string;
  type: FormFieldType;
  required?: boolean;
  placeholder?: string;
  options?: string[];
  min?: number | null;
  max?: number | null;
  maxLength?: number | null;
}

export type ConditionOp = 'equals' | 'not_equals' | 'contains' | 'not_contains' | 'greater_than' | 'less_than' | 'is_empty' | 'is_not_empty';
export const CONDITION_OPS: Record<ConditionOp, string> = {
  equals: 'is',
  not_equals: 'is not',
  contains: 'contains',
  not_contains: 'does not contain',
  greater_than: 'is greater than',
  less_than: 'is less than',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
};

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface HttpHeader {
  name: string;
  /** Plain headers: the value (a template). Secret headers never carry a value back to clients. */
  value?: string;
  secret?: boolean;
  /** Read-only: a secret value is stored for this header. */
  hasValue?: boolean;
  /** Write-only: a new secret value to store (removed from the definition before saving). */
  newValue?: string;
}

export type DelayUnit = 'minutes' | 'hours' | 'days';

interface S<T extends string> {
  id: string;
  type: T;
}
export type SendMessageStep = S<'send_message'> & {
  /** Channel id or a template like {{trigger.channel}}. */
  channelId: string;
  text: string;
  /** Optional: reply in this thread (template, e.g. {{trigger.message}}). */
  threadId?: string;
};
export type SendDmStep = S<'send_dm'> & { userId: string; text: string };
export type FormStep = S<'form'> & {
  title: string;
  fields: FormField[];
  /**
   * person: one person fills it in and the run waits (outputs = the answers);
   * channel: a "Fill out" button is posted in a channel, anyone there may answer (doesn't block).
   */
  audience: 'person' | 'channel';
  /** person: who fills it in (default {{trigger.user}}). */
  userId?: string;
  /** channel: where the button is posted. */
  channelId?: string;
  /** channel: the text next to the button. */
  prompt?: string;
  submitLabel?: string;
  /** Post each response: 'none', 'channel' (postChannelId) or 'thread' (channel audience: under the prompt). */
  postResponses?: 'none' | 'channel' | 'thread';
  postChannelId?: string;
};
export type AddToChannelStep = S<'add_to_channel'> & { channelId: string; userId: string };
export type ReminderStep = S<'reminder'> & { userId: string; text: string; amount: number; unit: DelayUnit };
export type ReactionStep = S<'add_reaction'> & { messageId: string; emoji: string };
export type TopicStep = S<'set_topic'> & { channelId: string; topic: string };
export type ActionItemStep = S<'action_item'> & { channelId: string; text: string; assigneeIds: string; dueInDays?: number | null };
export type HttpStep = S<'http'> & { method: HttpMethod; url: string; headers: HttpHeader[]; body?: string };
export type BranchStep = S<'branch'> & { left: string; op: ConditionOp; right: string; then: WorkflowStep[]; else: WorkflowStep[] };
export type DelayStep = S<'delay'> & { amount: number; unit: DelayUnit };
/** collab: add a row to a List (as the publisher, who must be able to edit it). Values are templates per column id. */
export type AddListRowStep = S<'add_list_row'> & { listId: string; values: Record<string, string> };
export type ApprovalStep = S<'approval'> & { approverId: string; text: string; then: WorkflowStep[]; else: WorkflowStep[] };

export type WorkflowStep =
  | SendMessageStep
  | SendDmStep
  | FormStep
  | AddToChannelStep
  | ReminderStep
  | ReactionStep
  | TopicStep
  | ActionItemStep
  | HttpStep
  | BranchStep
  | DelayStep
  | ApprovalStep
  | AddListRowStep;
export type WorkflowStepType = WorkflowStep['type'];

export const STEP_INFO: Record<WorkflowStepType, { label: string; emoji: string; description: string }> = {
  send_message: { label: 'Send a message to a channel', emoji: '💬', description: 'Post in a channel (or a thread) as the workflow' },
  send_dm: { label: 'Send a direct message', emoji: '✉️', description: 'Message one person from the workflow' },
  form: { label: 'Open a form', emoji: '📝', description: 'Collect answers from a person, or from anyone in a channel' },
  add_to_channel: { label: 'Add a person to a channel', emoji: '➕', description: 'Invite someone to a channel' },
  reminder: { label: 'Create a reminder', emoji: '⏰', description: 'Remind someone about something later' },
  add_reaction: { label: 'Add a reaction', emoji: '😀', description: 'React to a message with an emoji' },
  set_topic: { label: 'Update the channel topic', emoji: '🏷️', description: 'Change a channel’s topic' },
  action_item: { label: 'Create an “Action needed” item', emoji: '✅', description: 'Post a message that assigns people a to-do' },
  http: { label: 'Send an HTTP request', emoji: '🌐', description: 'Call another tool’s API or webhook; its JSON reply becomes variables' },
  branch: { label: 'If / else', emoji: '🔀', description: 'Run different steps depending on a value' },
  delay: { label: 'Wait', emoji: '⏳', description: 'Pause for minutes, hours or days' },
  approval: { label: 'Ask for approval', emoji: '🙋', description: 'Send Approve / Deny buttons to someone and branch on the answer' },
  add_list_row: { label: 'Add a row to a List', emoji: '📋', description: 'Add an item to a List you can edit, filled in with variables' },
};

export interface WorkflowDefinition {
  trigger: WorkflowTrigger;
  steps: WorkflowStep[];
}

export const emptyDefinition = (): WorkflowDefinition => ({ trigger: { type: 'shortcut', channelId: null }, steps: [] });

// ---------------------------------------------------------------- walking

export const hasArms = (s: WorkflowStep): s is BranchStep | ApprovalStep => s.type === 'branch' || s.type === 'approval';

/** Every step, depth first. */
export function allSteps(steps: WorkflowStep[]): WorkflowStep[] {
  const out: WorkflowStep[] = [];
  for (const s of steps) {
    out.push(s);
    if (hasArms(s)) out.push(...allSteps(s.then), ...allSteps(s.else));
  }
  return out;
}

export function findStep(steps: WorkflowStep[], id: string): WorkflowStep | null {
  return allSteps(steps).find((s) => s.id === id) ?? null;
}

/** A frame of the execution stack: the list at `path` (pairs of stepId + arm) and the next index in it. */
export interface StackFrame {
  path: [string, 'then' | 'else'][];
  index: number;
}

export function listAt(steps: WorkflowStep[], path: StackFrame['path']): WorkflowStep[] {
  let list = steps;
  for (const [id, arm] of path) {
    const s = list.find((x) => x.id === id);
    if (!s || !hasArms(s)) return [];
    list = s[arm];
  }
  return list;
}

/** Ids of the steps that have certainly run before `stepId` (earlier siblings of it and of its ancestors, and the ancestors). */
export function stepsBefore(steps: WorkflowStep[], stepId: string): WorkflowStep[] {
  const walk = (list: WorkflowStep[], acc: WorkflowStep[]): WorkflowStep[] | null => {
    const seen: WorkflowStep[] = [];
    for (const s of list) {
      if (s.id === stepId) return [...acc, ...seen];
      if (hasArms(s)) {
        for (const arm of [s.then, s.else]) {
          const r = walk(arm, [...acc, ...seen, s]);
          if (r) return r;
        }
      }
      seen.push(s);
    }
    return null;
  };
  return walk(steps, []) ?? allSteps(steps);
}

// ---------------------------------------------------------------- variables

export type VarType = 'text' | 'number' | 'user' | 'channel' | 'message' | 'date' | 'boolean' | 'json' | 'users';
export interface WorkflowVariable {
  /** e.g. "trigger.user" or "steps.s1.title" */
  path: string;
  label: string;
  type: VarType;
  /** Shown as a group heading in the picker. */
  group: string;
}

export function triggerVariables(t: WorkflowTrigger): WorkflowVariable[] {
  const g = 'Trigger';
  const v = (path: string, label: string, type: VarType): WorkflowVariable => ({ path: `trigger.${path}`, label, type, group: g });
  switch (t.type) {
    case 'shortcut':
      return [v('user', 'Person who used the shortcut', 'user'), v('channel', 'Channel the shortcut was used in', 'channel')];
    case 'member_joined':
      return [v('user', 'Person who joined', 'user'), v('channel', 'Channel they joined', 'channel'), v('inviter', 'Person who added them', 'user')];
    case 'reaction_added':
      return [
        v('user', 'Person who reacted', 'user'),
        v('channel', 'Channel', 'channel'),
        v('emoji', 'Emoji', 'text'),
        v('message', 'Message reacted to', 'message'),
        v('messageText', 'Text of the message', 'text'),
        v('messageAuthor', 'Author of the message', 'user'),
      ];
    case 'message_posted':
      return [v('user', 'Person who posted', 'user'), v('channel', 'Channel', 'channel'), v('message', 'The message', 'message'), v('text', 'Message text', 'text')];
    case 'schedule':
      return [v('date', 'Date it ran (YYYY-MM-DD)', 'text'), v('time', 'Time it ran (ISO)', 'date')];
    case 'webhook':
      return (t.variables ?? []).map((x) => v(x.name, x.name, x.type === 'user' ? 'user' : x.type === 'number' ? 'number' : x.type === 'boolean' ? 'boolean' : 'text'));
    case 'app_event':
      return [v('type', 'Event type', 'text'), v('user', 'Person', 'user'), v('channel', 'Channel', 'channel'), v('event', 'Event (JSON)', 'json')];
  }
}

export function stepVariables(s: WorkflowStep, index: number): WorkflowVariable[] {
  const group = `${index}. ${STEP_INFO[s.type].label}`;
  const v = (k: string, label: string, type: VarType): WorkflowVariable => ({ path: `steps.${s.id}.${k}`, label, type, group });
  switch (s.type) {
    case 'send_message':
    case 'send_dm':
    case 'action_item':
      return [v('message', 'The message sent', 'message')];
    case 'form': {
      if (s.audience === 'channel') return [v('message', 'The form message', 'message')];
      const typeOf = (f: FormField): VarType => (f.type === 'user' ? 'user' : f.type === 'channel' ? 'channel' : f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text');
      return [...s.fields.map((f) => v(f.id, f.label || f.id, typeOf(f))), v('submitter', 'Person who filled it in', 'user')];
    }
    case 'http':
      return [v('status', 'Response status code', 'number'), v('ok', 'Succeeded (true/false)', 'boolean'), v('body', 'Response JSON (add .field)', 'json'), v('text', 'Response text', 'text')];
    case 'approval':
      return [v('decision', 'Decision (approved / denied)', 'text'), v('decidedBy', 'Person who decided', 'user')];
    case 'reminder':
      return [v('remindAt', 'When the reminder is due', 'date')];
    case 'add_list_row':
      return [v('item', 'The new row (id)', 'text'), v('list', 'The list (id)', 'text')];
    default:
      return [];
  }
}

/** Variables a step may use: the trigger's plus the outputs of every step that ran before it. */
export function variablesBefore(def: WorkflowDefinition, stepId: string | null): WorkflowVariable[] {
  const order = new Map(allSteps(def.steps).map((s, i) => [s.id, i + 1]));
  const prior = stepId ? stepsBefore(def.steps, stepId) : allSteps(def.steps);
  return [
    ...triggerVariables(def.trigger),
    ...prior.flatMap((s) => stepVariables(s, order.get(s.id) ?? 0)),
    { path: 'workflow.name', label: 'Workflow name', type: 'text', group: 'Workflow' },
  ];
}

export function variableTypes(def: WorkflowDefinition): Map<string, VarType> {
  return new Map(variablesBefore(def, null).map((v) => [v.path, v.type]));
}

export const TEMPLATE_RE = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

/** Look up a dotted path in a plain object (no prototype walking). */
export function lookupPath(ctx: unknown, path: string): unknown {
  let cur: unknown = ctx;
  for (const k of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

const asText = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(asText).join(', ');
  try {
    return JSON.stringify(v);
  } catch {
    return '';
  }
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Fill in {{variables}}.
 *   text: for message bodies — people become mentions (<@id>) and channels links (<#id>);
 *   raw:  the plain value (ids stay ids);
 *   json: like raw, escaped to sit inside a JSON string literal.
 */
export function renderTemplate(tpl: string, ctx: unknown, types: Map<string, VarType> = new Map(), mode: 'text' | 'raw' | 'json' = 'raw'): string {
  return (tpl ?? '').replace(TEMPLATE_RE, (_m, path: string) => {
    const v = lookupPath(ctx, path);
    const type = types.get(path);
    if (mode === 'text') {
      const ids = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && UUID.test(x));
      if ((type === 'user' || type === 'users') && ids.length) return ids.map((id) => `<@${id}>`).join(', ');
      if (type === 'channel' && ids.length) return `<#${ids[0]}>`;
    }
    const s = asText(v);
    return mode === 'json' ? JSON.stringify(s).slice(1, -1) : s;
  });
}

/** The paths a template refers to. */
export function templatePaths(tpl: string | undefined | null): string[] {
  return [...(tpl ?? '').matchAll(TEMPLATE_RE)].map((m) => m[1]);
}

export function evaluateCondition(left: string, op: ConditionOp, right: string): boolean {
  const l = (left ?? '').trim();
  const r = (right ?? '').trim();
  const num = (x: string) => (x !== '' && Number.isFinite(Number(x)) ? Number(x) : null);
  switch (op) {
    case 'equals':
      return l.toLowerCase() === r.toLowerCase();
    case 'not_equals':
      return l.toLowerCase() !== r.toLowerCase();
    case 'contains':
      return l.toLowerCase().includes(r.toLowerCase());
    case 'not_contains':
      return !l.toLowerCase().includes(r.toLowerCase());
    case 'greater_than':
    case 'less_than': {
      const a = num(l);
      const b = num(r);
      if (a === null || b === null) return op === 'greater_than' ? l > r : l < r;
      return op === 'greater_than' ? a > b : a < b;
    }
    case 'is_empty':
      return l === '';
    case 'is_not_empty':
      return l !== '';
  }
}

// ---------------------------------------------------------------- forms

export interface FormValidation {
  ok: boolean;
  values: Record<string, string | number | string[] | null>;
  errors: Record<string, string>;
}

/** Check answers against the form (required, options, numbers, dates, lengths). Server re-checks people/channels exist. */
export function validateFormValues(fields: FormField[], input: Record<string, unknown>): FormValidation {
  const values: FormValidation['values'] = {};
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const raw = input?.[f.id];
    const empty = raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0);
    if (empty) {
      if (f.required) errors[f.id] = 'This is required';
      values[f.id] = f.type === 'multi_select' ? [] : null;
      continue;
    }
    switch (f.type) {
      case 'short_text':
      case 'long_text': {
        const s = String(raw).trim();
        const max = Math.min(f.maxLength ?? (f.type === 'short_text' ? 150 : 3000), WORKFLOW_LIMITS.maxTextLength);
        if (typeof raw !== 'string') errors[f.id] = 'Enter text';
        else if (s.length > max) errors[f.id] = `At most ${max} characters`;
        else if (f.required && !s) errors[f.id] = 'This is required';
        values[f.id] = s;
        break;
      }
      case 'number': {
        const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
        if (!Number.isFinite(n)) errors[f.id] = 'Enter a number';
        else if (f.min !== null && f.min !== undefined && n < f.min) errors[f.id] = `At least ${f.min}`;
        else if (f.max !== null && f.max !== undefined && n > f.max) errors[f.id] = `At most ${f.max}`;
        values[f.id] = n;
        break;
      }
      case 'date': {
        const s = String(raw);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) errors[f.id] = 'Pick a date';
        values[f.id] = s;
        break;
      }
      case 'select': {
        const s = String(raw);
        if (!(f.options ?? []).includes(s)) errors[f.id] = 'Pick one of the options';
        values[f.id] = s;
        break;
      }
      case 'multi_select': {
        const list = Array.isArray(raw) ? raw.map(String) : [String(raw)];
        if (list.some((x) => !(f.options ?? []).includes(x))) errors[f.id] = 'Pick from the options';
        values[f.id] = [...new Set(list)];
        break;
      }
      case 'user':
      case 'channel': {
        const s = String(raw);
        if (!UUID.test(s)) errors[f.id] = f.type === 'user' ? 'Pick a person' : 'Pick a channel';
        values[f.id] = s;
        break;
      }
    }
  }
  return { ok: Object.keys(errors).length === 0, values, errors };
}

/** Plain-text summary of answers (for posting responses). Ids render as mentions / channel links. */
export function formatFormResponses(fields: FormField[], values: Record<string, unknown>): string {
  return fields
    .map((f) => {
      const v = values[f.id];
      let s: string;
      if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) s = '_—_';
      else if (f.type === 'user') s = `<@${v}>`;
      else if (f.type === 'channel') s = `<#${v}>`;
      else if (Array.isArray(v)) s = v.join(', ');
      else s = String(v);
      return f.type === 'long_text' ? `*${f.label}*\n${s}` : `*${f.label}:* ${s}`;
    })
    .join('\n');
}

// ---------------------------------------------------------------- validation (publish)

export const STEP_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;

export interface DefinitionProblem {
  stepId: string | null;
  message: string;
}

const needs = (v: string | undefined | null) => !v || !v.trim();

/** Problems that stop a definition from being published (structure is checked separately by the server's schema). */
export function definitionProblems(def: WorkflowDefinition): DefinitionProblem[] {
  const out: DefinitionProblem[] = [];
  const t = def.trigger;
  const p = (stepId: string | null, message: string) => out.push({ stepId, message });
  if (TRIGGER_INFO[t.type].inChannel && t.type !== 'shortcut' && needs(t.channelId)) p(null, 'Choose the channel the trigger listens in');
  if (t.type === 'reaction_added' && needs(t.emoji)) p(null, 'Choose the emoji');
  if (t.type === 'message_posted') {
    if (!t.match || needs(t.match.pattern)) p(null, 'Enter the keyword or pattern to match');
    else if (t.match.mode === 'regex') {
      const e = regexProblem(t.match.pattern);
      if (e) p(null, e);
    }
  }
  if (t.type === 'schedule') {
    const s = t.schedule;
    if (!s || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)) p(null, 'Choose a time for the schedule');
    if (s?.frequency === 'weekly' && (s.weekday === undefined || s.weekday < 0 || s.weekday > 6)) p(null, 'Choose the day of the week');
    if (s?.frequency === 'monthly' && (!s.dayOfMonth || s.dayOfMonth < 1 || s.dayOfMonth > 31)) p(null, 'Choose the day of the month');
  }
  if (t.type === 'webhook') {
    const names = new Set<string>();
    for (const v of t.variables ?? []) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(v.name)) p(null, `Webhook variable “${v.name}”: use letters, digits and _`);
      if (names.has(v.name)) p(null, `Webhook variable “${v.name}” is listed twice`);
      names.add(v.name);
    }
  }
  if (t.type === 'app_event' && !t.eventType) p(null, 'Choose the event');
  const steps = allSteps(def.steps);
  if (!def.steps.length) p(null, 'Add at least one step');
  if (steps.length > WORKFLOW_LIMITS.maxSteps) p(null, `A workflow can have at most ${WORKFLOW_LIMITS.maxSteps} steps`);
  const ids = new Set<string>();
  const known = (stepId: string) => new Set(variablesBefore(def, stepId).map((v) => v.path));
  for (const s of steps) {
    if (!STEP_ID_RE.test(s.id) || ids.has(s.id)) p(s.id, 'Step id is invalid or used twice');
    ids.add(s.id);
    const vars = known(s.id);
    const check = (tpl: string | undefined, what: string) => {
      for (const path of templatePaths(tpl)) {
        const ok = vars.has(path) || [...vars].some((v) => path.startsWith(`${v}.`) && v.endsWith('.body'));
        if (!ok) p(s.id, `${what}: {{${path}}} isn’t available at this step`);
      }
    };
    switch (s.type) {
      case 'send_message':
        if (needs(s.channelId)) p(s.id, 'Choose a channel');
        if (needs(s.text)) p(s.id, 'Write the message');
        check(s.channelId, 'Channel');
        check(s.text, 'Message');
        check(s.threadId, 'Thread');
        break;
      case 'send_dm':
        if (needs(s.userId)) p(s.id, 'Choose who gets the message');
        if (needs(s.text)) p(s.id, 'Write the message');
        check(s.userId, 'Person');
        check(s.text, 'Message');
        break;
      case 'form': {
        if (needs(s.title)) p(s.id, 'Give the form a title');
        if (!s.fields.length) p(s.id, 'Add at least one question');
        if (s.fields.length > WORKFLOW_LIMITS.maxFormFields) p(s.id, `At most ${WORKFLOW_LIMITS.maxFormFields} questions`);
        const fids = new Set<string>();
        for (const f of s.fields) {
          if (!STEP_ID_RE.test(f.id) || fids.has(f.id) || f.id === 'submitter') p(s.id, `Question “${f.label}” has an invalid id`);
          fids.add(f.id);
          if (needs(f.label)) p(s.id, 'Every question needs a label');
          if ((f.type === 'select' || f.type === 'multi_select') && !(f.options ?? []).filter((o) => o.trim()).length) p(s.id, `“${f.label}”: add options`);
        }
        if (s.audience === 'channel' && needs(s.channelId)) p(s.id, 'Choose the channel to post the form in');
        if (s.audience === 'person' && needs(s.userId)) p(s.id, 'Choose who fills in the form');
        if (s.postResponses === 'channel' && needs(s.postChannelId)) p(s.id, 'Choose where responses are posted');
        if (s.audience === 'person' && s.postResponses === 'thread') p(s.id, 'Responses can be posted in a thread only for channel forms');
        check(s.userId, 'Person');
        check(s.channelId, 'Channel');
        check(s.postChannelId, 'Responses channel');
        check(s.prompt, 'Prompt');
        break;
      }
      case 'add_to_channel':
        if (needs(s.channelId) || needs(s.userId)) p(s.id, 'Choose the person and the channel');
        check(s.channelId, 'Channel');
        check(s.userId, 'Person');
        break;
      case 'reminder':
        if (needs(s.userId) || needs(s.text)) p(s.id, 'Choose who to remind and what about');
        if (!(s.amount > 0)) p(s.id, 'Choose when');
        check(s.userId, 'Person');
        check(s.text, 'Reminder');
        break;
      case 'add_reaction':
        if (needs(s.messageId) || needs(s.emoji)) p(s.id, 'Choose the message and the emoji');
        check(s.messageId, 'Message');
        break;
      case 'add_list_row':
        if (needs(s.listId)) p(s.id, 'Choose a list');
        if (!Object.values(s.values ?? {}).some((v) => v.trim())) p(s.id, 'Fill in at least one column');
        for (const [k, v] of Object.entries(s.values ?? {})) check(v, `Column ${k}`);
        break;
      case 'set_topic':
        if (needs(s.channelId)) p(s.id, 'Choose a channel');
        check(s.channelId, 'Channel');
        check(s.topic, 'Topic');
        break;
      case 'action_item':
        if (needs(s.channelId) || needs(s.text)) p(s.id, 'Choose the channel and write the to-do');
        if (needs(s.assigneeIds)) p(s.id, 'Choose who it’s assigned to');
        check(s.channelId, 'Channel');
        check(s.text, 'Message');
        check(s.assigneeIds, 'Assignees');
        break;
      case 'http': {
        if (needs(s.url)) p(s.id, 'Enter the URL');
        else if (!/^https?:\/\//i.test(s.url.trim()) && !s.url.trim().startsWith('{{')) p(s.id, 'The URL must start with https:// or http://');
        const hn = new Set<string>();
        for (const h of s.headers) {
          if (!/^[A-Za-z0-9-]{1,64}$/.test(h.name)) p(s.id, `Header “${h.name}” is not a valid name`);
          if (hn.has(h.name.toLowerCase())) p(s.id, `Header “${h.name}” is listed twice`);
          hn.add(h.name.toLowerCase());
          if (['host', 'content-length', 'connection', 'transfer-encoding'].includes(h.name.toLowerCase())) p(s.id, `Header “${h.name}” is set by Broken`);
          if (!h.secret) check(h.value, `Header ${h.name}`);
        }
        check(s.url, 'URL');
        check(s.body, 'Body');
        break;
      }
      case 'branch':
        if (needs(s.left)) p(s.id, 'Choose the value to check');
        check(s.left, 'Condition');
        check(s.right, 'Condition');
        break;
      case 'delay': {
        const days = s.amount / (s.unit === 'days' ? 1 : s.unit === 'hours' ? 24 : 1440);
        if (!(s.amount > 0) || days > WORKFLOW_LIMITS.maxDelayDays) p(s.id, `Wait between 1 minute and ${WORKFLOW_LIMITS.maxDelayDays} days`);
        break;
      }
      case 'approval':
        if (needs(s.approverId)) p(s.id, 'Choose the approver');
        if (needs(s.text)) p(s.id, 'Describe what is being approved');
        check(s.approverId, 'Approver');
        check(s.text, 'Request');
        break;
    }
  }
  return out;
}

/** A pattern we're willing to run: compiles, is short, has no nested quantifiers (catastrophic backtracking). */
export function regexProblem(pattern: string): string | null {
  if (pattern.length > WORKFLOW_LIMITS.maxRegexLength) return `Keep the pattern under ${WORKFLOW_LIMITS.maxRegexLength} characters`;
  try {
    new RegExp(pattern);
  } catch {
    return 'That pattern is not a valid regular expression';
  }
  if (/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]/.test(pattern)) return 'Nested repeats like (a+)+ can be very slow; simplify the pattern';
  if (/\\[1-9]/.test(pattern)) return 'Back-references are not supported';
  return null;
}

// ---------------------------------------------------------------- schedules

function zonedParts(ms: number, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
  const parts: Record<string, string> = {};
  for (const p of f.formatToParts(new Date(ms))) parts[p.type] = p.value;
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { y: +parts.year, m: +parts.month, d: +parts.day, h: +parts.hour % 24, mi: +parts.minute, s: +parts.second, wd };
}

/** Offset of `tz` from UTC at instant `ms`, in ms (east positive). */
function tzOffset(ms: number, tz: string): number {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/** The UTC instant of a wall-clock time in a zone (DST gaps resolve forward, overlaps to the first). */
export function zonedTimeToUtc(y: number, m: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - tzOffset(guess, tz);
  const o2 = tzOffset(t, tz);
  if (guess - o2 !== t) t = guess - o2;
  return new Date(t);
}

/** The next time a schedule fires strictly after `after`. */
export function nextScheduleRun(s: WorkflowSchedule, tz: string, after: Date): Date | null {
  const zone = isValidTimeZone(s.timezone || tz) ? s.timezone || tz : 'UTC';
  const [hh, mm] = s.time.split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  const start = zonedParts(after.getTime(), zone);
  for (let i = 0; i < 400; i++) {
    const day = new Date(Date.UTC(start.y, start.m - 1, start.d + i));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    const wd = day.getUTCDay();
    let ok = false;
    if (s.frequency === 'daily') ok = true;
    else if (s.frequency === 'weekdays') ok = wd >= 1 && wd <= 5;
    else if (s.frequency === 'weekly') ok = wd === (s.weekday ?? 1);
    else if (s.frequency === 'monthly') {
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      ok = d === Math.min(s.dayOfMonth ?? 1, last);
    }
    if (!ok) continue;
    const at = zonedTimeToUtc(y, m, d, hh, mm, zone);
    if (at.getTime() > after.getTime()) return at;
  }
  return null;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAY_NAMES = WEEKDAYS;

export function describeSchedule(s: WorkflowSchedule, tz: string): string {
  const zone = s.timezone || tz;
  const when =
    s.frequency === 'daily'
      ? 'Every day'
      : s.frequency === 'weekdays'
        ? 'Every weekday'
        : s.frequency === 'weekly'
          ? `Every ${WEEKDAYS[s.weekday ?? 1]}`
          : `Monthly on day ${s.dayOfMonth ?? 1}`;
  return `${when} at ${s.time} (${zone})`;
}

export function describeTrigger(t: WorkflowTrigger, opts: { channelName?: (id: string) => string | undefined; timezone?: string } = {}): string {
  const ch = t.channelId ? `#${opts.channelName?.(t.channelId) ?? 'channel'}` : '';
  switch (t.type) {
    case 'shortcut':
      return ch ? `Shortcut in ${ch}` : 'Shortcut';
    case 'member_joined':
      return `Someone joins ${ch || 'a channel'}`;
    case 'reaction_added':
      return `Reaction ${t.emoji ?? ''} in ${ch || 'a channel'}`;
    case 'message_posted':
      return `Message ${t.match?.mode === 'regex' ? 'matches' : 'contains'} “${t.match?.pattern ?? ''}” in ${ch || 'a channel'}`;
    case 'schedule':
      return t.schedule ? describeSchedule(t.schedule, opts.timezone ?? 'UTC') : 'Schedule';
    case 'webhook':
      return 'Webhook';
    case 'app_event':
      return `Event: ${t.eventType ?? '—'}${ch ? ` in ${ch}` : ''}`;
  }
}

// ---------------------------------------------------------------- templates

let seq = 0;
/** A short unique step id (client side). */
export function newStepId(prefix = 's'): string {
  seq = (seq + 1) % 1000;
  return `${prefix}${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 5)}${seq}`.toLowerCase().replace(/[^a-z0-9_]/g, '');
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  emoji: string;
  definition: WorkflowDefinition;
}

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'welcome',
    name: 'Welcome new members',
    emoji: '👋',
    description: 'Send a friendly DM to everyone who joins a channel.',
    definition: {
      trigger: { type: 'member_joined', channelId: null },
      steps: [{ id: 'welcome', type: 'send_dm', userId: '{{trigger.user}}', text: 'Welcome to {{trigger.channel}}, {{trigger.user}}! 👋 Say hi and tell us what you’re working on.' }],
    },
  },
  {
    id: 'standup',
    name: 'Daily standup',
    emoji: '☀️',
    description: 'Every weekday morning, post a standup form in a channel; answers go in the thread.',
    definition: {
      trigger: { type: 'schedule', schedule: { frequency: 'weekdays', time: '09:30' } },
      steps: [
        {
          id: 'standup',
          type: 'form',
          title: 'Daily standup',
          audience: 'channel',
          channelId: '',
          prompt: '☀️ Good morning! Share your standup update.',
          submitLabel: 'Post update',
          postResponses: 'thread',
          fields: [
            { id: 'yesterday', label: 'What did you do yesterday?', type: 'long_text', required: true },
            { id: 'today', label: 'What will you do today?', type: 'long_text', required: true },
            { id: 'blockers', label: 'Anything blocking you?', type: 'short_text' },
          ],
        },
      ],
    },
  },
  {
    id: 'incident',
    name: 'Incident report',
    emoji: '🚨',
    description: 'A shortcut that collects an incident report and posts it to your incidents channel.',
    definition: {
      trigger: { type: 'shortcut', channelId: null, label: 'Report an incident' },
      steps: [
        {
          id: 'report',
          type: 'form',
          title: 'Report an incident',
          audience: 'person',
          userId: '{{trigger.user}}',
          submitLabel: 'Report',
          postResponses: 'none',
          fields: [
            { id: 'title', label: 'What’s happening?', type: 'short_text', required: true },
            { id: 'severity', label: 'Severity', type: 'select', required: true, options: ['SEV1', 'SEV2', 'SEV3'] },
            { id: 'details', label: 'Details', type: 'long_text' },
          ],
        },
        { id: 'post', type: 'send_message', channelId: '', text: '🚨 *{{steps.report.severity}}: {{steps.report.title}}*\nReported by {{trigger.user}}\n{{steps.report.details}}' },
        {
          id: 'sev1',
          type: 'branch',
          left: '{{steps.report.severity}}',
          op: 'equals',
          right: 'SEV1',
          then: [{ id: 'page', type: 'add_reaction', messageId: '{{steps.post.message}}', emoji: '🔥' }],
          else: [],
        },
      ],
    },
  },
  {
    id: 'approval',
    name: 'Request approval',
    emoji: '🙋',
    description: 'Collect a request, ask an approver, and tell the requester the answer.',
    definition: {
      trigger: { type: 'shortcut', channelId: null, label: 'Request approval' },
      steps: [
        {
          id: 'request',
          type: 'form',
          title: 'Request approval',
          audience: 'person',
          userId: '{{trigger.user}}',
          submitLabel: 'Send request',
          postResponses: 'none',
          fields: [
            { id: 'what', label: 'What do you need?', type: 'short_text', required: true },
            { id: 'amount', label: 'Amount', type: 'number', min: 0 },
            { id: 'approver', label: 'Who should approve it?', type: 'user', required: true },
          ],
        },
        {
          id: 'ask',
          type: 'approval',
          approverId: '{{steps.request.approver}}',
          text: '{{trigger.user}} asks: *{{steps.request.what}}* ({{steps.request.amount}})',
          then: [{ id: 'yes', type: 'send_dm', userId: '{{trigger.user}}', text: '✅ {{steps.ask.decidedBy}} approved “{{steps.request.what}}”.' }],
          else: [{ id: 'no', type: 'send_dm', userId: '{{trigger.user}}', text: '❌ {{steps.ask.decidedBy}} declined “{{steps.request.what}}”.' }],
        },
      ],
    },
  },
  {
    id: 'webhook',
    name: 'Forward a webhook to a channel',
    emoji: '🔗',
    description: 'Give Zapier, Make, n8n or any tool a URL; what they send is posted in a channel.',
    definition: {
      trigger: { type: 'webhook', variables: [{ name: 'title', type: 'text', required: true }, { name: 'url', type: 'text' }] },
      steps: [{ id: 'post', type: 'send_message', channelId: '', text: '🔗 *{{trigger.title}}*\n{{trigger.url}}' }],
    },
  },
];

// ---------------------------------------------------------------- API shapes

export type WorkflowRunStatus = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';
export type WorkflowStepStatus = 'running' | 'waiting' | 'succeeded' | 'failed' | 'skipped';

export interface WorkflowSummary {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  iconEmoji: string | null;
  ownerId: string | null;
  ownerName: string | null;
  collaboratorIds: string[];
  triggerType: WorkflowTriggerType;
  triggerSummary: string;
  published: boolean;
  publishedVersion: number;
  publishedAt: string | null;
  /** The draft differs from the published version. */
  hasUnpublishedChanges: boolean;
  enabled: boolean;
  /** An admin turned it off (only an admin can turn it back on). */
  adminDisabled: boolean;
  channelIds: string[];
  lastRunAt: string | null;
  lastRunStatus: WorkflowRunStatus | null;
  canEdit: boolean;
  updatedAt: string;
}

export interface WorkflowDetail extends WorkflowSummary {
  draft: WorkflowDefinition;
  publishedDefinition: WorkflowDefinition | null;
  /** Webhook trigger: the URL's last characters (the full URL is shown once). */
  webhookHint: string | null;
  versions: { version: number; publishedAt: string; publishedBy: string | null; publishedByName: string | null }[];
  nextRunAt: string | null;
}

export interface WorkflowRunStepInfo {
  stepId: string;
  type: WorkflowStepType;
  status: WorkflowStepStatus;
  attempts: number;
  output: Record<string, unknown> | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface WorkflowRunInfo {
  id: string;
  workflowId: string;
  version: number;
  status: WorkflowRunStatus;
  test: boolean;
  triggerType: WorkflowTriggerType;
  triggeredBy: string | null;
  triggeredByName: string | null;
  error: string | null;
  waitingFor: { kind: 'form' | 'approval' | 'delay' | 'retry'; stepId: string; userId?: string | null; resumeAt?: string | null } | null;
  createdAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  stepCount: number;
}

export interface WorkflowRunDetail extends WorkflowRunInfo {
  trigger: Record<string, unknown>;
  steps: WorkflowRunStepInfo[];
  definition: WorkflowDefinition;
}

/** A form someone is asked to fill in. */
export interface WorkflowFormRequest {
  runId: string;
  stepId: string;
  workflowId: string;
  workflowName: string;
  workflowEmoji: string | null;
  title: string;
  fields: FormField[];
  submitLabel: string;
  /** channel forms: earlier answers by this person (to edit). */
  previous?: Record<string, unknown> | null;
  createdAt: string;
}

export interface WorkflowShortcut {
  id: string;
  name: string;
  label: string;
  iconEmoji: string | null;
  description: string;
}

export interface AdminWorkflowRow {
  id: string;
  name: string;
  iconEmoji: string | null;
  ownerId: string | null;
  ownerName: string | null;
  triggerType: WorkflowTriggerType;
  triggerSummary: string;
  published: boolean;
  enabled: boolean;
  adminDisabled: boolean;
  lastRunAt: string | null;
  lastRunStatus: WorkflowRunStatus | null;
  runs7d: number;
  failures7d: number;
  createdAt: string;
}

/** Result of starting a workflow (shortcut / test): the run, and the form to show right away if it's waiting on you. */
export interface WorkflowStartResult {
  run: WorkflowRunInfo;
  form: WorkflowFormRequest | null;
}
