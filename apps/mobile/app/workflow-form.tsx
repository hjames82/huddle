import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { validateFormValues, type FormField, type WorkflowFormRequest } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { ActionSheet, Button, Chip, ErrorText, Loading, TextField, useToast } from '../src/components/ui';
import { Text } from '../src/ui/Text';
import { openWorkflowForm } from '../src/workflows';

/** Fill in a workflow's form (from a "Fill out" button, a shortcut, or Workflows → Waiting for you). */
export default function WorkflowFormScreen() {
  const t = useTheme();
  const toast = useToast();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const { runId, stepId } = useLocalSearchParams<{ runId: string; stepId: string }>();
  const [form, setForm] = useState<WorkflowFormRequest | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!wid || !runId || !stepId) return;
    api
      .workflowForm(wid, runId, stepId)
      .then((r) => {
        setForm(r.form);
        const v: Record<string, unknown> = {};
        for (const f of r.form.fields) v[f.id] = r.form.previous?.[f.id] ?? (f.type === 'multi_select' ? [] : '');
        setValues(v);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [wid, runId, stepId]);

  const set = (id: string, v: unknown) => {
    setValues((x) => ({ ...x, [id]: v }));
    setErrors(({ [id]: _gone, ...rest }) => rest);
  };

  async function submit() {
    if (!form || !wid) return;
    const check = validateFormValues(form.fields, values);
    setErrors(check.errors);
    if (!check.ok) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.submitWorkflowForm(wid, form.runId, form.stepId, check.values);
      toast(`Sent to ${form.workflowName}`, 'check');
      if (r.next) openWorkflowForm(r.next.runId, r.next.stepId, true);
      else router.back();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ title: form?.title ?? 'Form' }} />
      {!form ? (
        error ? (
          <View style={{ padding: 16 }}>
            <ErrorText>{error}</ErrorText>
          </View>
        ) : (
          <Loading />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
          <Text style={{ color: t.muted }}>
            {form.workflowEmoji ?? '⚡'} {form.workflowName}
            {form.previous ? ' · sending again updates your answer' : ''}
          </Text>
          {form.fields.map((f) => (
            <FieldInput key={f.id} field={f} value={values[f.id]} error={errors[f.id]} onChange={(v) => set(f.id, v)} />
          ))}
          {error ? <ErrorText>{error}</ErrorText> : null}
          <Button title={busy ? 'Sending…' : form.submitLabel} onPress={submit} loading={busy} />
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

function FieldInput({ field: f, value, error, onChange }: { field: FormField; value: unknown; error?: string; onChange: (v: unknown) => void }) {
  const t = useTheme();
  const { state } = useStore();
  const [picking, setPicking] = useState(false);
  const label = `${f.label}${f.required ? ' *' : ''}`;
  const err = error ? <Text style={{ color: t.danger, fontSize: 13 }}>{error}</Text> : null;
  const heading = (
    <Text style={{ fontWeight: '700', fontSize: 15 }} accessibilityRole="header">
      {label}
    </Text>
  );
  switch (f.type) {
    case 'short_text':
    case 'long_text':
    case 'date':
      return (
        <TextField
          label={label}
          value={String(value ?? '')}
          onChangeText={onChange}
          multiline={f.type === 'long_text'}
          placeholder={f.type === 'date' ? 'YYYY-MM-DD' : f.placeholder}
          maxLength={f.maxLength ?? (f.type === 'long_text' ? 3000 : f.type === 'date' ? 10 : 150)}
          error={error}
          style={f.type === 'long_text' ? { minHeight: 96, textAlignVertical: 'top' } : undefined}
        />
      );
    case 'number':
      return <TextField label={label} value={String(value ?? '')} onChangeText={(v) => onChange(v === '' ? '' : Number(v))} keyboardType="decimal-pad" error={error} />;
    case 'select':
    case 'multi_select': {
      const list = Array.isArray(value) ? (value as string[]) : [];
      return (
        <View style={{ gap: 8 }}>
          {heading}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {(f.options ?? []).filter(Boolean).map((o) => {
              const on = f.type === 'select' ? value === o : list.includes(o);
              return <Chip key={o} label={o} selected={on} onPress={() => onChange(f.type === 'select' ? o : on ? list.filter((x) => x !== o) : [...list, o])} />;
            })}
          </View>
          {err}
        </View>
      );
    }
    case 'user':
    case 'channel': {
      const options =
        f.type === 'user'
          ? Object.values(state.members)
              .filter((m) => !m.deactivated)
              .sort((a, b) => a.displayName.localeCompare(b.displayName))
              .map((m) => ({ id: m.userId, label: m.displayName }))
          : state.channels.filter((c) => c.kind === 'public' || c.kind === 'private').map((c) => ({ id: c.id, label: `#${c.name}` }));
      const current = options.find((o) => o.id === value);
      return (
        <View style={{ gap: 8 }}>
          {heading}
          <Button kind="secondary" title={current?.label ?? (f.type === 'user' ? 'Choose a person' : 'Choose a channel')} icon={f.type === 'user' ? 'user' : 'hash'} onPress={() => setPicking(true)} />
          {err}
          <ActionSheet visible={picking} onClose={() => setPicking(false)} title={f.label} actions={options.map((o) => ({ label: o.label, checked: o.id === value, onPress: () => (onChange(o.id), setPicking(false)) }))} />
        </View>
      );
    }
  }
}
