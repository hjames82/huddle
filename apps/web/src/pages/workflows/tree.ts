import { hasArms, newStepId, type WorkflowStep, type WorkflowStepType } from '@huddle/shared';

/** Immutable edits on the step tree. A list is addressed as 'root' or `<stepId>:then|else`. */
export type ListKey = 'root' | `${string}:${'then' | 'else'}`;

export function editList(steps: WorkflowStep[], key: ListKey, fn: (list: WorkflowStep[]) => WorkflowStep[]): WorkflowStep[] {
  if (key === 'root') return fn(steps);
  const [id, arm] = key.split(':') as [string, 'then' | 'else'];
  return steps.map((s) => {
    if (!hasArms(s)) return s;
    if (s.id === id) return { ...s, [arm]: fn(s[arm]) } as WorkflowStep;
    return { ...s, then: editList(s.then, key, fn), else: editList(s.else, key, fn) } as WorkflowStep;
  });
}

export function updateStep(steps: WorkflowStep[], id: string, patch: Partial<WorkflowStep>): WorkflowStep[] {
  return steps.map((s) => {
    if (s.id === id) return { ...s, ...patch } as WorkflowStep;
    if (hasArms(s)) return { ...s, then: updateStep(s.then, id, patch), else: updateStep(s.else, id, patch) } as WorkflowStep;
    return s;
  });
}

export function removeStep(steps: WorkflowStep[], id: string): WorkflowStep[] {
  return steps
    .filter((s) => s.id !== id)
    .map((s) => (hasArms(s) ? ({ ...s, then: removeStep(s.then, id), else: removeStep(s.else, id) } as WorkflowStep) : s));
}

export function moveStep(steps: WorkflowStep[], id: string, dir: -1 | 1): WorkflowStep[] {
  const i = steps.findIndex((s) => s.id === id);
  if (i >= 0) {
    const j = i + dir;
    if (j < 0 || j >= steps.length) return steps;
    const copy = [...steps];
    [copy[i], copy[j]] = [copy[j], copy[i]];
    return copy;
  }
  return steps.map((s) => (hasArms(s) ? ({ ...s, then: moveStep(s.then, id, dir), else: moveStep(s.else, id, dir) } as WorkflowStep) : s));
}

export function newStep(type: WorkflowStepType): WorkflowStep {
  const id = newStepId(type.replace(/[^a-z]/g, '').slice(0, 4));
  switch (type) {
    case 'send_message':
      return { id, type, channelId: '{{trigger.channel}}', text: '' };
    case 'send_dm':
      return { id, type, userId: '{{trigger.user}}', text: '' };
    case 'form':
      return { id, type, title: 'A few questions', audience: 'person', userId: '{{trigger.user}}', postResponses: 'none', submitLabel: 'Submit', fields: [{ id: 'answer', label: 'Your answer', type: 'short_text', required: true }] };
    case 'add_to_channel':
      return { id, type, channelId: '', userId: '{{trigger.user}}' };
    case 'reminder':
      return { id, type, userId: '{{trigger.user}}', text: '', amount: 1, unit: 'days' };
    case 'add_reaction':
      return { id, type, messageId: '', emoji: '✅' };
    case 'set_topic':
      return { id, type, channelId: '{{trigger.channel}}', topic: '' };
    case 'action_item':
      return { id, type, channelId: '{{trigger.channel}}', text: '', assigneeIds: '{{trigger.user}}', dueInDays: 2 };
    case 'http':
      return { id, type, method: 'POST', url: 'https://', headers: [], body: '{\n  "text": "{{workflow.name}}"\n}' };
    case 'branch':
      return { id, type, left: '', op: 'equals', right: '', then: [], else: [] };
    case 'delay':
      return { id, type, amount: 1, unit: 'hours' };
    case 'approval':
      return { id, type, approverId: '', text: '', then: [], else: [] };
    case 'add_list_row':
      return { id, type, listId: '', values: {} };
  }
}

/** A readable id for a form question from its label. */
export function fieldId(label: string, taken: string[]): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[^a-z]+/, '').slice(0, 24) || 'q';
  let id = base;
  for (let i = 2; taken.includes(id) || id === 'submitter'; i++) id = `${base}_${i}`;
  return id;
}
