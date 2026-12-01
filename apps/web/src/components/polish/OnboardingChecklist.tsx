import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ONBOARDING_STEPS, type OnboardingState, type OnboardingStepId } from '@huddle/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { useShell } from '../../state/shell';
import { useWorkspace } from '../../state/workspace';
import { Button, IconButton } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/Toast';

/**
 * polish: first-run checklist for owners of a new workspace — invite people, create a channel,
 * set up email, install the mobile app, try Today. Steps tick themselves when the server can tell
 * (invites, channels, a phone signed in, email configured); the rest can be ticked by hand.
 * Dismissible (synced, per person).
 */
export function OnboardingChecklist({ onTryToday }: { onTryToday?: () => void }) {
  const { wid, workspace } = useWorkspace();
  const { user } = useAuth();
  const { openDialog } = useShell();
  const nav = useNavigate();
  const toast = useToast();
  const [s, setS] = useState<OnboardingState | null>(null);

  useEffect(() => {
    let live = true;
    api.onboarding(wid).then((r) => live && setS(r.onboarding), () => {});
    return () => {
      live = false;
    };
  }, [wid]);

  if (!s || !s.eligible || s.dismissed) return null;
  const done = new Set(s.done);
  if (done.size === ONBOARDING_STEPS.length) return null;

  const set = (b: { step?: OnboardingStepId; done?: boolean; dismissed?: boolean }) =>
    api.updateOnboarding(wid, b).then((r) => setS(r.onboarding), () => toast('Couldn’t save that. Try again.'));

  const action = (id: OnboardingStepId) => {
    switch (id) {
      case 'invite':
        return { label: 'Invite', run: () => openDialog('invite') };
      case 'channel':
        return { label: 'Create', run: () => openDialog('channel') };
      case 'email':
        return user?.isPlatformAdmin
          ? { label: 'Set up', run: () => nav('/platform/integrations') }
          : { label: 'Mark done', run: () => void set({ step: 'email' }) };
      case 'mobile':
        return { label: 'Mark done', run: () => void set({ step: 'mobile' }) };
      case 'today':
        return {
          label: 'Show me',
          run: () => {
            void set({ step: 'today' });
            onTryToday?.();
          },
        };
    }
  };
  const hint = (id: OnboardingStepId, fallback: string) => {
    if (id === 'email' && !user?.isPlatformAdmin) return 'Ask whoever runs your Broken server to connect Brevo or SMTP (Platform → Integrations).';
    if (id === 'mobile') return `Install Broken on your phone and sign in as ${user?.email ?? 'you'}. It ticks itself once your phone is signed in.`;
    return fallback;
  };

  const pct = Math.round((done.size / ONBOARDING_STEPS.length) * 100);
  return (
    <section className="onboarding" aria-labelledby="onboarding-title">
      <div className="onboarding-head">
        <Icon name="flag" size={18} />
        <h2 id="onboarding-title">Get {workspace.name} ready</h2>
        <span className="muted small">
          {done.size} of {ONBOARDING_STEPS.length} done
        </span>
        <span className="grow" />
        <IconButton size="sm" icon="close" label="Dismiss checklist" onClick={() => void set({ dismissed: true })} />
      </div>
      <div className="onboarding-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Setup progress">
        <span style={{ width: `${pct}%` }} />
      </div>
      <ul className="onboarding-steps">
        {ONBOARDING_STEPS.map((st) => {
          const isDone = done.has(st.id);
          const a = action(st.id);
          return (
            <li key={st.id} className={`onboarding-step ${isDone ? 'done' : ''}`}>
              <button
                type="button"
                className="onboarding-check"
                role="checkbox"
                aria-checked={isDone}
                aria-label={`${st.title}${isDone ? ', done' : ''}`}
                onClick={() => void set({ step: st.id, done: !isDone })}
              >
                {isDone && <Icon name="check" size={13} />}
              </button>
              <div className="text">
                <div className="title">{st.title}</div>
                {!isDone && <div className="hint">{hint(st.id, st.hint)}</div>}
              </div>
              {!isDone && (
                <Button size="sm" onClick={a.run}>
                  {a.label}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
