import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { WORKFLOW_TEMPLATES, type WorkflowFormRequest, type WorkflowSummary, type WorkflowTemplate } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { PageHead } from '../Discover';
import { Empty } from '../../components/Empty';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/Button';
import { Tabs } from '../../components/ui/Tabs';
import { Tag } from '../../components/ui/Badge';
import { TextField } from '../../components/ui/Field';
import { openWorkflowForm } from '../../components/workflows/WorkflowForm';
import { RunStatus } from './bits';

type View = 'mine' | 'shared' | 'workspace';

/** Workflows: yours, shared with you, and the shortcuts in this workspace; templates to start from. */
export function WorkflowsPage() {
  const { wid, me } = useWorkspace();
  const nav = useNavigate();
  const [view, setView] = useState<View>(me.role === 'guest' ? 'workspace' : 'mine');
  const [lists, setLists] = useState<Partial<Record<View, WorkflowSummary[]>>>({});
  const [canCreate, setCanCreate] = useState(false);
  const [forms, setForms] = useState<WorkflowFormRequest[]>([]);
  const [creating, setCreating] = useState<WorkflowTemplate | 'blank' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    for (const v of ['mine', 'shared', 'workspace'] as View[])
      api
        .listWorkflows(wid, v)
        .then((r) => {
          setLists((l) => ({ ...l, [v]: r.workflows }));
          setCanCreate(r.canCreate);
        })
        .catch((e) => setErr(errMsg(e)));
    api.pendingWorkflowForms(wid).then((r) => setForms(r.forms)).catch(() => {});
  }, [wid]);

  const list = lists[view];
  return (
    <div className="pane page workflows-page">
      <PageHead title="Workflows" icon="flow">
        {canCreate && (
          <Button variant="primary" size="sm" icon="plus" onClick={() => setCreating('blank')}>
            New workflow
          </Button>
        )}
      </PageHead>
      <div className="page-sub">
        <Tabs<View>
          label="Workflows"
          value={view}
          onChange={setView}
          items={[
            { id: 'mine', label: 'Yours', count: lists.mine?.length ?? null, hidden: me.role === 'guest' },
            { id: 'shared', label: 'Shared with you', count: lists.shared?.length ?? null, hidden: me.role === 'guest' },
            { id: 'workspace', label: 'In this workspace', count: lists.workspace?.length ?? null },
          ]}
        />
      </div>
      {err && <div className="error-box inset">{err}</div>}
      <div className="page-body">
        {forms.length > 0 && (
          <section className="card wf-waiting">
            <h3>Waiting for you</h3>
            <ul className="wf-list">
              {forms.map((f) => (
                <li key={`${f.runId}:${f.stepId}`} className="wf-row">
                  <span className="wf-emoji" aria-hidden>
                    {f.workflowEmoji ?? '⚡'}
                  </span>
                  <div className="grow">
                    <b>{f.title}</b>
                    <div className="muted small">
                      {f.workflowName} · {relLabel(f.createdAt)}
                    </div>
                  </div>
                  <Button size="sm" variant="primary" onClick={() => openWorkflowForm(f)}>
                    Fill out
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {canCreate && view === 'mine' && (
          <section className="wf-templates" aria-label="Templates">
            <h3 className="section-title">Start from a template</h3>
            <div className="wf-template-grid">
              {WORKFLOW_TEMPLATES.map((t) => (
                <button key={t.id} type="button" className="wf-template" onClick={() => setCreating(t)}>
                  <span className="wf-template-emoji" aria-hidden>
                    {t.emoji}
                  </span>
                  <b>{t.name}</b>
                  <span className="muted small">{t.description}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {!list ? (
          <p className="muted">Loading…</p>
        ) : list.length === 0 ? (
          <Empty icon="flow" title={view === 'workspace' ? 'No shortcuts yet' : view === 'shared' ? 'Nothing shared with you' : 'No workflows yet'}>
            {view === 'workspace'
              ? 'Published shortcuts show up here and in ⚡ Workflows in the channels they’re added to.'
              : view === 'shared'
                ? 'When someone adds you as a collaborator, their workflow shows up here.'
                : canCreate
                  ? 'Automate the routine: welcome people, collect requests with a form, ask for approvals, or connect other tools with webhooks.'
                  : 'Only admins can build workflows in this workspace.'}
          </Empty>
        ) : (
          <ul className="wf-list">
            {list.map((w) => (
              <li key={w.id} className="wf-row">
                <span className="wf-emoji" aria-hidden>
                  {w.iconEmoji ?? '⚡'}
                </span>
                <div className="grow">
                  <b>{w.name}</b> {!w.published && <Tag>Draft</Tag>} {w.published && w.hasUnpublishedChanges && <Tag tone="warn">Unpublished changes</Tag>}{' '}
                  {(!w.enabled || w.adminDisabled) && <Tag tone="danger">{w.adminDisabled ? 'Turned off by an admin' : 'Off'}</Tag>}
                  <div className="muted small">
                    {w.triggerSummary}
                    {view !== 'mine' && w.ownerName ? ` · by ${w.ownerName}` : ''}
                    {w.lastRunAt ? ` · last ran ${relLabel(w.lastRunAt)}` : ''}
                  </div>
                </div>
                {w.lastRunStatus && <RunStatus status={w.lastRunStatus} />}
                {w.canEdit ? (
                  <Link className="btn sm" to={`/w/${wid}/workflows/${w.id}`}>
                    Open
                  </Link>
                ) : (
                  w.description && <span className="muted small wf-desc">{w.description}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {creating && <CreateWorkflowModal template={creating === 'blank' ? null : creating} onClose={() => setCreating(null)} onCreated={(id) => nav(`/w/${wid}/workflows/${id}`)} />}
    </div>
  );
}

function CreateWorkflowModal({ template, onClose, onCreated }: { template: WorkflowTemplate | null; onClose: () => void; onCreated: (id: string) => void }) {
  const { wid } = useWorkspace();
  const [name, setName] = useState(template?.name ?? '');
  const [emoji, setEmoji] = useState(template?.emoji ?? '⚡');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function create() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.createWorkflow(wid, { name: name.trim(), iconEmoji: emoji.trim() || null, templateId: template?.id, description: template?.description });
      onCreated(r.workflow.id);
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  }
  return (
    <Modal
      title={template ? `New workflow: ${template.name}` : 'New workflow'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!name.trim() || busy} onClick={create}>
            {busy ? 'Creating…' : 'Create'}
          </Button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create();
        }}
      >
        {err && <div className="error-box">{err}</div>}
        {template && <p className="muted">{template.description}</p>}
        <div className="app-create-row">
          <TextField label="Icon" value={emoji} maxLength={8} onChange={(e) => setEmoji(e.target.value)} className="input app-emoji-input" />
          <TextField label="Name" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} placeholder="e.g. Welcome new people" />
        </div>
        <p className="muted small">It starts as a draft only you can see. Publish it when it’s ready; it then runs with your permissions.</p>
      </form>
    </Modal>
  );
}
