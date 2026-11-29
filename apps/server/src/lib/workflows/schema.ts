import { STEP_ID_RE, WORKFLOW_EVENT_TYPES, WORKFLOW_LIMITS, type WorkflowDefinition, type WorkflowStep } from '@huddle/shared';
import { z } from '../validate';

/**
 * The structure of a workflow definition (what the builder may save). Semantic checks that only
 * matter for publishing (a channel was chosen, variables exist at that step…) live in
 * definitionProblems() in shared, so the builder can show the same list.
 */

const T = (max: number = WORKFLOW_LIMITS.maxTextLength) => z.string().max(max);
const Id = z.string().regex(STEP_ID_RE, 'invalid id');
const Ref = T(200).default(''); // a uuid or a {{template}}
const Unit = z.enum(['minutes', 'hours', 'days']);

const FormField = z
  .object({
    id: Id,
    label: T(150),
    type: z.enum(['short_text', 'long_text', 'select', 'multi_select', 'user', 'channel', 'date', 'number']),
    required: z.boolean().optional(),
    placeholder: T(150).optional(),
    options: z.array(T(100)).max(50).optional(),
    min: z.number().finite().nullish(),
    max: z.number().finite().nullish(),
    maxLength: z.number().int().min(1).max(WORKFLOW_LIMITS.maxTextLength).nullish(),
  })
  .strict();

const Header = z
  .object({
    name: z.string().max(64),
    value: T(2000).optional(),
    secret: z.boolean().optional(),
    hasValue: z.boolean().optional(),
    newValue: T(4000).optional(),
  })
  .strict();

const base = { id: Id };
export const StepSchema: z.ZodType<WorkflowStep> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({ ...base, type: z.literal('send_message'), channelId: Ref, text: T(), threadId: T(200).optional() }).strict(),
    z.object({ ...base, type: z.literal('send_dm'), userId: Ref, text: T() }).strict(),
    z
      .object({
        ...base,
        type: z.literal('form'),
        title: T(150),
        fields: z.array(FormField).max(WORKFLOW_LIMITS.maxFormFields),
        audience: z.enum(['person', 'channel']),
        userId: T(200).optional(),
        channelId: T(200).optional(),
        prompt: T(1000).optional(),
        submitLabel: T(40).optional(),
        postResponses: z.enum(['none', 'channel', 'thread']).optional(),
        postChannelId: T(200).optional(),
      })
      .strict(),
    z.object({ ...base, type: z.literal('add_to_channel'), channelId: Ref, userId: Ref }).strict(),
    z.object({ ...base, type: z.literal('reminder'), userId: Ref, text: T(1000), amount: z.number().int().min(0).max(100000), unit: Unit }).strict(),
    z.object({ ...base, type: z.literal('add_reaction'), messageId: Ref, emoji: T(32) }).strict(),
    z.object({ ...base, type: z.literal('set_topic'), channelId: Ref, topic: T(250) }).strict(),
    z.object({ ...base, type: z.literal('add_list_row'), listId: Ref, values: z.record(z.string().max(64), T(2000)).refine((v) => Object.keys(v).length <= 50, 'Too many columns') }).strict(),
    z.object({ ...base, type: z.literal('action_item'), channelId: Ref, text: T(), assigneeIds: T(2000), dueInDays: z.number().int().min(0).max(365).nullish() }).strict(),
    z
      .object({ ...base, type: z.literal('http'), method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']), url: T(2000), headers: z.array(Header).max(20), body: T(20000).optional() })
      .strict(),
    z
      .object({
        ...base,
        type: z.literal('branch'),
        left: T(500),
        op: z.enum(['equals', 'not_equals', 'contains', 'not_contains', 'greater_than', 'less_than', 'is_empty', 'is_not_empty']),
        right: T(500).default(''),
        then: z.array(StepSchema).max(WORKFLOW_LIMITS.maxSteps),
        else: z.array(StepSchema).max(WORKFLOW_LIMITS.maxSteps),
      })
      .strict(),
    z.object({ ...base, type: z.literal('delay'), amount: z.number().int().min(0).max(100000), unit: Unit }).strict(),
    z
      .object({
        ...base,
        type: z.literal('approval'),
        approverId: Ref,
        text: T(),
        then: z.array(StepSchema).max(WORKFLOW_LIMITS.maxSteps),
        else: z.array(StepSchema).max(WORKFLOW_LIMITS.maxSteps),
      })
      .strict(),
  ]),
) as any;

export const TriggerSchema = z
  .object({
    type: z.enum(['shortcut', 'member_joined', 'reaction_added', 'message_posted', 'schedule', 'webhook', 'app_event']),
    channelId: z.string().uuid().nullish(),
    label: T(80).optional(),
    emoji: T(32).optional(),
    match: z.object({ mode: z.enum(['contains', 'equals', 'starts_with', 'regex']), pattern: T(WORKFLOW_LIMITS.maxRegexLength), caseSensitive: z.boolean().optional() }).strict().optional(),
    schedule: z
      .object({
        frequency: z.enum(['daily', 'weekdays', 'weekly', 'monthly']),
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM'),
        weekday: z.number().int().min(0).max(6).optional(),
        dayOfMonth: z.number().int().min(1).max(31).optional(),
        timezone: z.string().max(64).nullish(),
      })
      .strict()
      .optional(),
    variables: z
      .array(z.object({ name: z.string().max(40), type: z.enum(['text', 'number', 'boolean', 'user']), required: z.boolean().optional() }).strict())
      .max(30)
      .optional(),
    eventType: z.enum(WORKFLOW_EVENT_TYPES).optional(),
  })
  .strict();

export const DefinitionSchema: z.ZodType<WorkflowDefinition> = z.object({ trigger: TriggerSchema, steps: z.array(StepSchema).max(WORKFLOW_LIMITS.maxSteps) }).strict() as any;
