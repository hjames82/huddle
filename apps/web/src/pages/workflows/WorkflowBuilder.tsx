import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  allSteps,
  definitionProblems,
  describeTrigger,
  hasArms,
  STEP_INFO,
  TRIGGER_INFO,
  variablesBefore,
  type WorkflowDefinition,
  type WorkflowDetail,
  type WorkflowRunDetail,
  type WorkflowRunInfo,
  type WorkflowStep,
  type WorkflowStepType,
} from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { useSocketEvent } from '../../state/socket';
import { Button, IconButton } from '../../components/ui/Button';
import { Tabs } from '../../components/ui/Tabs';
import { Tag } from '../../components/ui/Badge';
import { Menu, type MenuEntry } from '../../components/ui/Menu';
import { Icon } from '../../components/ui/Icon';
import { Switch } from '../../components/ui/Field';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { Modal } from '../../components/Modal';
import { Empty } from '../../components/Empty';
import { SecretOnce } from '../../components/apps/bits';
import { openWorkflowForm } from '../../components/workflows/WorkflowForm';
import { StepEditor, TriggerEditor } from './Editors';
import { previewTemplate, RunStatus } from './bits';
import { editList, moveStep, newStep, removeStep, updateStep, type ListKey } from './tree';

type Tab = 'build' | 'runs' | 'settings';
type Selected = 'trigger' | string;

/** The Workflow Builder: a vertical flow of trigger + steps, an editor panel, test, publish, run history, settings. */
export function WorkflowBuilderPage() {
  const { wid, workspace, channels } = useWorkspace();
  const { workflowId = '', tab: tabParam } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const ask = useConfirm();
  const [wf, setWf] = useState<WorkflowDetail | null>(null);
  const [draft, setDraft] = useState<WorkflowDefinition | null>(null);
  const [selected, setSelected] = useState<Selected>('trigger');
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [err, setErr] = useState<string | null>(null);
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tab: Tab = tabParam === 'runs' || tabParam === 'settings' ? tabParam : 'build';

  const load = useCallback(
    () =>
      api
        .getWorkflow(wid, workflowId)
        .then((r) => {
          setWf(r.workflow);
          setDraft(r.workflow.draft);
        })
        .catch((e) => setErr(errMsg(e))),
    [wid, workflowId],
  );
  useEffect(() => {
    load();
  }, [load]);

  const save = useCallback(
    async (d: WorkflowDefinition, v: number) => {
      setSaving('saving');
      try {
        const r = await api.updateWorkflow(wid, workflowId, { draft: d });
        setWf(r.workflow);
        // Only take the server's copy (secrets marked as stored) if nothing changed meanwhile.
        if (v === version.current) setDraft(r.workflow.draft);
        setSaving('saved');
      } catch (e) {
        setSaving('error');
        setErr(errMsg(e));
      }
    },
    [wid, workflowId],
  );

  const change = (d: WorkflowDefinition) => {
    setDraft(d);
    const v = ++version.current;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save(d, v), 700);
  };
  const flush = async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      if (draft) await save(draft, version.current);
    }
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const problems = useMemo(() => (draft ? definitionProblems(draft) : []), [draft]);
  const channelName = (id: string) => channels.find((c) => c.id === id)?.name;

  if (err && !wf) return <div className="pane page"><div className="page-body"><div className="error-box">{err}</div></div></div>;
  if (!wf || !draft) return <div className="pane page"><p className="muted page-body">Loading…</p></div>;

  const setStep = (id: string, p: Partial<WorkflowStep>) => change({ ...draft, steps: updateStep(draft.steps, id, p) });
  const add = (key: ListKey, index: number, type: WorkflowStepType) => {
    const s = newStep(type);
    change({ ...draft, steps: editList(draft.steps, key, (l) => [...l.slice(0, index), s, ...l.slice(index)]) });
    setSelected(s.id);
  };
  const selectedStep = selected === 'trigger' ? null : allSteps(draft.steps).find((s) => s.id === selected) ?? null;

  async function publish() {
    await flush();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.publishWorkflow(wid, workflowId);
      setWf(r.workflow);
      setDraft(r.workflow.draft);
      if (r.webhookUrl) setWebhookUrl(r.webhookUrl);
      toast(`Published version ${r.workflow.publishedVersion}`, 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const more: MenuEntry[] = [
    { label: 'Run history', icon: 'history', onSelect: () => nav(`/w/${wid}/workflows/${workflowId}/runs`) },
    { label: 'Settings & sharing', icon: 'settings', onSelect: () => nav(`/w/${wid}/workflows/${workflowId}/settings`) },
    'sep',
    {
      label: 'Delete workflow',
      icon: 'trash',
      danger: true,
      onSelect: async () => {
        if (!(await ask({ title: `Delete ${wf.name}?`, body: 'It stops running everywhere and its run history is deleted. Messages it posted stay.', confirmLabel: 'Delete', danger: true }))) return;
        await api.deleteWorkflow(wid, workflowId).then(() => nav(`/w/${wid}/workflows`)).catch((e) => toast(errMsg(e), 'error'));
      },
    },
  ];

  return (
    <div className="pane page wf-builder">
      <header className="page-head wf-head">
        <Link to={`/w/${wid}/workflows`} className="icon-btn" aria-label="All workflows" data-tooltip="All workflows">
          <Icon name="back" size={16} />
        </Link>
        <input
          className="wf-emoji-input"
          aria-label="Workflow icon"
          value={wf.iconEmoji ?? ''}
          maxLength={8}
          onChange={(e) => setWf({ ...wf, iconEmoji: e.target.value })}
          onBlur={(e) => api.updateWorkflow(wid, workflowId, { iconEmoji: e.target.value.trim() || null }).catch((x) => toast(errMsg(x), 'error'))}
        />
        <input
          className="wf-name-input"
          aria-label="Workflow name"
          value={wf.name}
          maxLength={80}
          onChange={(e) => setWf({ ...wf, name: e.target.value })}
          onBlur={(e) => e.target.value.trim() && api.updateWorkflow(wid, workflowId, { name: e.target.value.trim() }).catch((x) => toast(errMsg(x), 'error'))}
        />
        {wf.published ? <Tag tone="accent">v{wf.publishedVersion} live</Tag> : <Tag>Draft</Tag>}
        {wf.published && wf.hasUnpublishedChanges && <Tag tone="warn">Unpublished changes</Tag>}
        {wf.adminDisabled && <Tag tone="danger">Turned off by an admin</Tag>}
        <div className="grow" />
        <span className="muted small wf-save" role="status">
          {saving === 'saving' ? 'Saving…' : saving === 'saved' ? 'Draft saved' : saving === 'error' ? 'Not saved' : ''}
        </span>
        {wf.published && (
          <label className="wf-enabled">
            <Switch
              on={wf.enabled && !wf.adminDisabled}
              disabled={wf.adminDisabled}
              label="Workflow on"
              onChange={(v) =>
                api
                  .setWorkflowEnabled(wid, workflowId, v)
                  .then((r) => (setWf(r.workflow), toast(v ? 'Workflow turned on' : 'Workflow turned off')))
                  .catch((e) => toast(errMsg(e), 'error'))
              }
            />
            <span className="small">{wf.enabled && !wf.adminDisabled ? 'On' : 'Off'}</span>
          </label>
        )}
        <Button size="sm" icon="play" disabled={problems.length > 0} onClick={async () => (await flush(), setTesting(true))} data-tooltip={problems.length ? 'Fix the problems first' : 'Run the draft as you'}>
          Test run
        </Button>
        <Button size="sm" variant="primary" disabled={busy || problems.length > 0 || (wf.published && !wf.hasUnpublishedChanges && saving !== 'saving')} onClick={publish}>
          {wf.published ? 'Publish changes' : 'Publish'}
        </Button>
        <Menu label="More workflow actions" items={more} align="end">
          <Icon name="moreV" size={16} />
        </Menu>
      </header>
      <div className="page-sub">
        <Tabs<Tab>
          label="Workflow"
          value={tab}
          onChange={(t) => nav(`/w/${wid}/workflows/${workflowId}${t === 'build' ? '' : `/${t}`}`)}
          items={[
            { id: 'build', label: 'Build', icon: 'flow' },
            { id: 'runs', label: 'Run history', icon: 'history' },
            { id: 'settings', label: 'Settings', icon: 'settings' },
          ]}
        />
      </div>
      {err && (
        <div className="error-box inset" role="alert">
          {err}{' '}
          <button type="button" className="link-btn" onClick={() => setErr(null)}>
            Dismiss
          </button>
        </div>
      )}
      {webhookUrl && (
        <div className="inset">
          <SecretOnce label="Webhook URL" value={webhookUrl}>
            <p className="muted small">POST JSON with the variables you declared. Anyone with this URL can start the workflow.</p>
          </SecretOnce>
        </div>
      )}

      {tab === 'build' && (
        <div className="wf-build">
          <div className="wf-canvas" aria-label="Workflow steps">
            <button type="button" className={`wf-node wf-trigger ${selected === 'trigger' ? 'on' : ''}`} onClick={() => setSelected('trigger')}>
              <span className="wf-node-icon" aria-hidden>
                <Icon name="zap" size={16} />
              </span>
              <span className="grow">
                <span className="wf-node-kicker">Trigger · {TRIGGER_INFO[draft.trigger.type].label}</span>
                <b>{describeTrigger(draft.trigger, { channelName, timezone: workspace.settings.workflowsTimezone })}</b>
              </span>
              {problems.some((p) => p.stepId === null) && <span className="wf-dot-bad" aria-label="Needs attention" />}
            </button>
            <StepList
              steps={draft.steps}
              listKey="root"
              selected={selected}
              onSelect={setSelected}
              onAdd={add}
              problems={problems}
              onMove={(id, d) => change({ ...draft, steps: moveStep(draft.steps, id, d) })}
              onRemove={(id) => {
                change({ ...draft, steps: removeStep(draft.steps, id) });
                setSelected('trigger');
              }}
              def={draft}
            />
            <div className="wf-end" aria-hidden>
              End
            </div>
          </div>
          <aside className="wf-panel">
            {selected === 'trigger' || !selectedStep ? (
              <TriggerEditor
                trigger={draft.trigger}
                timezone={workspace.settings.workflowsTimezone}
                onChange={(trigger) => change({ ...draft, trigger })}
                webhook={
                  <WebhookBox
                    hint={wf.webhookHint}
                    published={wf.published}
                    onRegenerate={async () => {
                      if (!(await ask({ title: 'Make a new webhook URL?', body: 'The current URL stops working right away. Update it in the tools that use it.', confirmLabel: 'Make new URL' }))) return;
                      const r = await api.regenerateWorkflowWebhook(wid, workflowId).catch((e) => (toast(errMsg(e), 'error'), null));
                      if (r) setWebhookUrl(r.webhookUrl);
                      load();
                    }}
                  />
                }
              />
            ) : (
              <StepEditor key={selectedStep.id} step={selectedStep} vars={variablesBefore(draft, selectedStep.id)} onChange={(p) => setStep(selectedStep.id, p)} />
            )}
            {problems.length > 0 && (
              <section className="wf-problems" aria-label="Before you can publish">
                <h4>
                  <Icon name="warning" size={14} /> Before you can publish
                </h4>
                <ul>
                  {problems.slice(0, 8).map((p, i) => (
                    <li key={i}>
                      <button type="button" className="link-btn" onClick={() => setSelected(p.stepId ?? 'trigger')}>
                        {p.stepId ? `${stepLabel(draft, p.stepId)}: ` : 'Trigger: '}
                        {p.message}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        </div>
      )}
      {tab === 'runs' && <RunHistory wf={wf} />}
      {tab === 'settings' && <WorkflowSettings wf={wf} onChange={setWf} />}
      {testing && <TestRunModal wf={wf} draft={draft} onClose={() => setTesting(false)} onDone={() => nav(`/w/${wid}/workflows/${workflowId}/runs`)} />}
    </div>
  );
}

function stepLabel(def: WorkflowDefinition, id: string) {
  const i = allSteps(def.steps).findIndex((s) => s.id === id);
  const s = allSteps(def.steps)[i];
  return s ? `Step ${i + 1} (${STEP_INFO[s.type].label})` : id;
}

function stepSummary(s: WorkflowStep, def: WorkflowDefinition): ReactNode {
  const vars = variablesBefore(def, s.id);
  switch (s.type) {
    case 'send_message':
    case 'send_dm':
      return s.text ? previewTemplate(s.text.slice(0, 140), vars) : <span className="muted">No message yet</span>;
    case 'form':
      return `${s.title} · ${s.fields.length} question${s.fields.length === 1 ? '' : 's'} · ${s.audience === 'person' ? 'one person' : 'anyone in a channel'}`;
    case 'http':
      return `${s.method} ${s.url}`;
    case 'branch':
      return s.left ? previewTemplate(`If ${s.left} ${s.op.replace(/_/g, ' ')} ${s.right}`, vars) : 'Choose a condition';
    case 'delay':
      return `Wait ${s.amount} ${s.unit}`;
    case 'approval':
      return s.text ? previewTemplate(s.text.slice(0, 140), vars) : 'Describe the request';
    case 'reminder':
      return `In ${s.amount} ${s.unit}: ${s.text}`;
    case 'add_reaction':
      return `React with ${s.emoji}`;
    case 'set_topic':
      return s.topic ? previewTemplate(s.topic, vars) : '';
    case 'action_item':
      return s.text ? previewTemplate(s.text.slice(0, 140), vars) : '';
    case 'add_list_row':
      return s.listId ? `${Object.values(s.values).filter((v) => v.trim()).length} column(s) filled in` : 'Choose a list';
    default:
      return STEP_INFO[s.type].description;
  }
}

const ADDABLE: WorkflowStepType[] = ['send_message', 'send_dm', 'form', 'approval', 'branch', 'delay', 'http', 'add_to_channel', 'reminder', 'add_reaction', 'set_topic', 'action_item', 'add_list_row'];

function AddStep({ onAdd, label = 'Add a step' }: { onAdd: (t: WorkflowStepType) => void; label?: string }) {
  return (
    <div className="wf-add">
      <Menu
        label={label}
        className="wf-add-btn"
        width={320}
        tooltip={false}
        items={ADDABLE.map((t) => ({ label: STEP_INFO[t].label, icon: <span className="wf-menu-emoji">{STEP_INFO[t].emoji}</span>, hint: undefined, onSelect: () => onAdd(t) }))}
      >
        <Icon name="plus" size={14} /> <span>{label}</span>
      </Menu>
    </div>
  );
}

function StepList({
  steps,
  listKey,
  selected,
  onSelect,
  onAdd,
  onMove,
  onRemove,
  problems,
  def,
}: {
  steps: WorkflowStep[];
  listKey: ListKey;
  selected: Selected;
  onSelect: (id: string) => void;
  onAdd: (key: ListKey, index: number, t: WorkflowStepType) => void;
  onMove: (id: string, d: -1 | 1) => void;
  onRemove: (id: string) => void;
  problems: { stepId: string | null }[];
  def: WorkflowDefinition;
}) {
  const order = useMemo(() => new Map(allSteps(def.steps).map((s, i) => [s.id, i + 1])), [def]);
  return (
    <ol className="wf-steps">
      {steps.map((s, i) => (
        <li key={s.id} className="wf-step-item">
          <AddStep onAdd={(t) => onAdd(listKey, i, t)} label="Add a step here" />
          <div className={`wf-node ${selected === s.id ? 'on' : ''}`}>
            <button type="button" className="wf-node-main" onClick={() => onSelect(s.id)} aria-label={`Step ${order.get(s.id)}: ${STEP_INFO[s.type].label}`}>
              <span className="wf-node-icon" aria-hidden>
                {STEP_INFO[s.type].emoji}
              </span>
              <span className="grow wf-node-text">
                <span className="wf-node-kicker">
                  {order.get(s.id)}. {STEP_INFO[s.type].label}
                </span>
                <span className="wf-node-sum">{stepSummary(s, def)}</span>
              </span>
              {problems.some((p) => p.stepId === s.id) && <span className="wf-dot-bad" aria-label="Needs attention" />}
            </button>
            <span className="wf-node-tools">
              <IconButton size="sm" icon="arrowUp" label="Move up" disabled={i === 0} onClick={() => onMove(s.id, -1)} />
              <IconButton size="sm" icon="arrowDown" label="Move down" disabled={i === steps.length - 1} onClick={() => onMove(s.id, 1)} />
              <IconButton size="sm" icon="trash" label="Remove step" onClick={() => onRemove(s.id)} />
            </span>
          </div>
          {hasArms(s) && (
            <div className="wf-arms">
              {(['then', 'else'] as const).map((arm) => (
                <div key={arm} className={`wf-arm ${arm}`}>
                  <div className="wf-arm-label">{s.type === 'approval' ? (arm === 'then' ? 'If approved' : 'If denied') : arm === 'then' ? 'Then' : 'Otherwise'}</div>
                  <StepList steps={s[arm]} listKey={`${s.id}:${arm}`} selected={selected} onSelect={onSelect} onAdd={onAdd} onMove={onMove} onRemove={onRemove} problems={problems} def={def} />
                </div>
              ))}
            </div>
          )}
        </li>
      ))}
      <li className="wf-step-item last">
        <AddStep onAdd={(t) => onAdd(listKey, steps.length, t)} label={listKey === 'root' ? 'Add a step' : 'Add a step'} />
      </li>
    </ol>
  );
}

function WebhookBox({ hint, published, onRegenerate }: { hint: string | null; published: boolean; onRegenerate: () => void }) {
  return (
    <div className="wf-sub">
      <span className="field-label">Webhook URL</span>
      {hint ? (
        <p className="small">
          <code>…/api/workflows/hooks/{hint}</code> <span className="muted">(shown in full only when created)</span>
        </p>
      ) : (
        <p className="muted small">{published ? 'No URL yet.' : 'Publish to get the URL.'}</p>
      )}
      {hint && (
        <Button size="sm" variant="ghost" icon="refresh" onClick={onRegenerate}>
          Make a new URL
        </Button>
      )}
      <p className="muted small">
        Send <code>POST</code> with <code>Content-Type: application/json</code> and a body like <code>{'{"text": "…"}'}</code>. Zapier: “Webhooks by Zapier → POST”; Make: “HTTP → Make a request”; n8n: “HTTP Request” node. Add an <code>Idempotency-Key</code> header to avoid duplicates on retries.
      </p>
    </div>
  );
}

function TestRunModal({ wf, draft, onClose, onDone }: { wf: WorkflowDetail; draft: WorkflowDefinition; onClose: () => void; onDone: () => void }) {
  const { wid, channels, activeChannelId } = useWorkspace();
  const toast = useToast();
  const inChannel = TRIGGER_INFO[draft.trigger.type].inChannel;
  const mine = channels.filter((c) => (c.kind === 'public' || c.kind === 'private') && c.isMember);
  const [channelId, setChannelId] = useState(draft.trigger.channelId ?? (mine.find((c) => c.id === activeChannelId) ?? mine[0])?.id ?? '');
  const [sample, setSample] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fields = draft.trigger.type === 'webhook' ? (draft.trigger.variables ?? []).map((v) => v.name) : draft.trigger.type === 'message_posted' ? ['text'] : draft.trigger.type === 'reaction_added' ? ['emoji'] : [];
  async function run() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.testWorkflow(wid, wf.id, { channelId: inChannel || channelId ? channelId || undefined : undefined, sample });
      if (r.form) openWorkflowForm(r.form);
      toast(r.run.status === 'failed' ? `Test run failed: ${r.run.error}` : `Test run ${r.run.status}`, r.run.status === 'failed' ? 'error' : 'success');
      onClose();
      if (!r.form) onDone();
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Test run"
      subtitle="Runs the draft now, as you. It really posts messages and calls URLs."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon="play" disabled={busy || (inChannel && !channelId)} onClick={run}>
            {busy ? 'Running…' : 'Run test'}
          </Button>
        </>
      }
    >
      <div className="form">
        {err && <div className="error-box">{err}</div>}
        <label className="field">
          <span className="field-label">Run as if it was triggered in</span>
          <span className="select">
            <select value={channelId} onChange={(e) => setChannelId(e.target.value)}>
              {!inChannel && <option value="">No channel</option>}
              {mine.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
          </span>
        </label>
        {fields.map((f) => (
          <label key={f} className="field">
            <span className="field-label">Sample {f}</span>
            <input className="input" value={sample[f] ?? ''} onChange={(e) => setSample({ ...sample, [f]: e.target.value })} />
          </label>
        ))}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- run history

function RunHistory({ wf }: { wf: WorkflowDetail }) {
  const { wid, memberMap } = useWorkspace();
  const toast = useToast();
  const [runs, setRuns] = useState<WorkflowRunInfo[] | null>(null);
  const [open, setOpen] = useState<WorkflowRunDetail | null>(null);
  const load = useCallback(() => api.workflowRuns(wid, wf.id).then((r) => setRuns(r.runs)).catch((e) => toast(errMsg(e), 'error')), [wid, wf.id, toast]);
  useEffect(() => {
    load();
  }, [load]);
  const openRun = useCallback((id: string) => api.workflowRun(wid, id).then((r) => setOpen(r.run)).catch((e) => toast(errMsg(e), 'error')), [wid, toast]);
  useSocketEvent('workflow.run', (p) => {
    if (p.workflowId !== wf.id) return;
    setRuns((l) => (l ? (l.some((r) => r.id === p.run.id) ? l.map((r) => (r.id === p.run.id ? p.run : r)) : [p.run, ...l]) : l));
    if (open?.id === p.run.id) openRun(p.run.id);
  });
  if (!runs) return <p className="muted page-body">Loading…</p>;
  return (
    <div className="page-body wf-runs">
      {runs.length === 0 ? (
        <Empty icon="history" title="No runs yet">
          Each run shows up here with every step’s result, so you can see what happened and fix what didn’t.
        </Empty>
      ) : (
        <table className="table wf-runs-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Started</th>
              <th>By</th>
              <th>Duration</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} className={open?.id === r.id ? 'on' : ''}>
                <td>
                  <RunStatus status={r.status} /> {r.test && <Tag>Test</Tag>}
                </td>
                <td title={fullLabel(r.createdAt)}>{relLabel(r.createdAt)}</td>
                <td>{r.triggeredByName ?? (r.triggeredBy ? memberMap.get(r.triggeredBy)?.displayName : null) ?? TRIGGER_INFO[r.triggerType].label}</td>
                <td>{r.durationMs !== null ? formatMs(r.durationMs) : r.waitingFor ? waitingLabel(r) : '—'}</td>
                <td>
                  <span className="muted small wf-run-error">{r.error}</span>{' '}
                  <Button size="sm" variant="ghost" onClick={() => openRun(r.id)}>
                    Steps
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <RunDetailModal run={open} onClose={() => setOpen(null)} onChanged={() => (load(), openRun(open.id))} />}
    </div>
  );
}

const formatMs = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
const waitingLabel = (r: WorkflowRunInfo) =>
  r.waitingFor?.kind === 'delay' ? `waiting until ${r.waitingFor.resumeAt ? new Date(r.waitingFor.resumeAt).toLocaleString() : '…'}` : r.waitingFor?.kind === 'retry' ? 'retrying soon' : `waiting for a ${r.waitingFor?.kind}`;

function RunDetailModal({ run, onClose, onChanged }: { run: WorkflowRunDetail; onClose: () => void; onChanged: () => void }) {
  const { wid } = useWorkspace();
  const toast = useToast();
  const order = new Map(allSteps(run.definition.steps).map((s, i) => [s.id, { n: i + 1, s }]));
  return (
    <Modal
      title={
        <span>
          Run <RunStatus status={run.status} />
        </span>
      }
      subtitle={`${relLabel(run.createdAt)} · version ${run.version || 'draft'}${run.test ? ' · test run' : ''}`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          {run.status === 'failed' && (
            <Button variant="primary" icon="refresh" onClick={() => api.retryWorkflowRun(wid, run.id).then(() => (toast('Retrying from the failed step'), onChanged())).catch((e) => toast(errMsg(e), 'error'))}>
              Retry from failed step
            </Button>
          )}
          {(run.status === 'waiting' || run.status === 'queued') && (
            <Button variant="danger-ghost" onClick={() => api.cancelWorkflowRun(wid, run.id).then(() => (toast('Run cancelled'), onChanged())).catch((e) => toast(errMsg(e), 'error'))}>
              Cancel run
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      {run.error && <div className="error-box">{run.error}</div>}
      <details className="wf-json">
        <summary>Trigger data</summary>
        <pre>{JSON.stringify(run.trigger, null, 2)}</pre>
      </details>
      <ol className="wf-run-steps">
        {run.steps.map((s) => {
          const info = order.get(s.stepId);
          return (
            <li key={s.stepId} className={`wf-run-step ${s.status}`}>
              <div className="wf-run-step-head">
                <span aria-hidden>{STEP_INFO[s.type]?.emoji}</span>
                <b>
                  {info?.n ?? '?'}. {STEP_INFO[s.type]?.label ?? s.type}
                </b>
                <span className={`tag wf-status ${s.status === 'succeeded' ? 'ok' : s.status === 'failed' ? 'danger' : s.status === 'waiting' ? 'warn' : ''}`}>{s.status}</span>
                <span className="muted small">
                  {s.durationMs !== null ? formatMs(s.durationMs) : ''}
                  {s.attempts > 1 ? ` · ${s.attempts} attempts` : ''}
                </span>
              </div>
              {s.error && <div className="error-text small">{s.error}</div>}
              {s.output && Object.keys(s.output).length > 0 && (
                <details className="wf-json">
                  <summary>Output</summary>
                  <pre>{JSON.stringify(s.output, null, 2)}</pre>
                </details>
              )}
            </li>
          );
        })}
        {run.steps.length === 0 && <li className="muted">No steps ran.</li>}
      </ol>
    </Modal>
  );
}

// ---------------------------------------------------------------- settings

function WorkflowSettings({ wf, onChange }: { wf: WorkflowDetail; onChange: (w: WorkflowDetail) => void }) {
  const { wid, me, members, memberMap, channels } = useWorkspace();
  const toast = useToast();
  const [desc, setDesc] = useState(wf.description);
  const [addCh, setAddCh] = useState('');
  const [addPerson, setAddPerson] = useState('');
  const canShare = wf.ownerId === me.userId || me.role === 'owner' || me.role === 'admin';
  const run = (p: Promise<{ workflow: WorkflowDetail }>, ok?: string) => p.then((r) => (onChange(r.workflow), ok && toast(ok, 'success'))).catch((e) => toast(errMsg(e), 'error'));
  const myChannels = channels.filter((c) => (c.kind === 'public' || c.kind === 'private') && c.isMember && !wf.channelIds.includes(c.id));
  return (
    <div className="page-body wf-settings">
      <section className="card">
        <h3>About</h3>
        <label className="field">
          <span className="field-label">Description</span>
          <textarea className="input" rows={2} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} onBlur={() => desc !== wf.description && run(api.updateWorkflow(wid, wf.id, { description: desc }), 'Saved')} />
        </label>
        <p className="muted small">
          Owner: <b>{wf.ownerName ?? 'nobody'}</b>
          {wf.published && wf.versions[0] && (
            <>
              {' '}
              · Runs as <b>{wf.versions[0].publishedByName ?? 'the publisher'}</b>, the last person to publish it — with their permissions in channels, never more.
            </>
          )}
        </p>
      </section>

      <section className="card">
        <h3>Channels</h3>
        <p className="muted small">Shortcuts show in ⚡ Workflows, and channel triggers fire, only in channels the workflow is added to.</p>
        <ul className="wf-chip-list">
          {wf.channelIds.map((id) => (
            <li key={id} className="chip">
              #{channels.find((c) => c.id === id)?.name ?? 'private channel'}
              <IconButton size="sm" icon="close" label="Remove from channel" onClick={() => run(api.removeWorkflowFromChannel(wid, wf.id, id))} />
            </li>
          ))}
          {wf.channelIds.length === 0 && <li className="muted small">Not added to any channel yet.</li>}
        </ul>
        <div className="wf-row-fields">
          <span className="select">
            <select aria-label="Add to channel" value={addCh} onChange={(e) => setAddCh(e.target.value)}>
              <option value="">Choose a channel…</option>
              {myChannels.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
          </span>
          <Button size="sm" disabled={!addCh} onClick={() => (run(api.addWorkflowToChannel(wid, wf.id, addCh), 'Added'), setAddCh(''))}>
            Add to channel
          </Button>
        </div>
      </section>

      <section className="card">
        <h3>Collaborators</h3>
        <p className="muted small">Collaborators can edit, test and publish this workflow and see its run history.</p>
        <ul className="wf-chip-list">
          {wf.collaboratorIds.map((id) => (
            <li key={id} className="chip">
              {memberMap.get(id)?.displayName ?? 'Someone'}
              {canShare && <IconButton size="sm" icon="close" label="Remove collaborator" onClick={() => run(api.setWorkflowCollaborators(wid, wf.id, wf.collaboratorIds.filter((x) => x !== id)))} />}
            </li>
          ))}
          {wf.collaboratorIds.length === 0 && <li className="muted small">Only you{wf.ownerId !== me.userId ? ' and the owner' : ''}.</li>}
        </ul>
        {canShare && (
          <div className="wf-row-fields">
            <span className="select">
              <select aria-label="Add collaborator" value={addPerson} onChange={(e) => setAddPerson(e.target.value)}>
                <option value="">Choose a person…</option>
                {members
                  .filter((m) => !m.deactivated && m.role !== 'guest' && m.userId !== wf.ownerId && !wf.collaboratorIds.includes(m.userId))
                  .map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName}
                    </option>
                  ))}
              </select>
            </span>
            <Button size="sm" disabled={!addPerson} onClick={() => (run(api.setWorkflowCollaborators(wid, wf.id, [...wf.collaboratorIds, addPerson]), 'Collaborator added'), setAddPerson(''))}>
              Add
            </Button>
          </div>
        )}
      </section>

      {wf.versions.length > 0 && (
        <section className="card">
          <h3>Versions</h3>
          <ul className="wf-versions">
            {wf.versions.map((v) => (
              <li key={v.version}>
                <b>v{v.version}</b> <span className="muted small">published {relLabel(v.publishedAt)} by {v.publishedByName ?? 'someone'}</span>
              </li>
            ))}
          </ul>
          {wf.nextRunAt && <p className="muted small">Next scheduled run: {new Date(wf.nextRunAt).toLocaleString()}</p>}
        </section>
      )}
    </div>
  );
}
