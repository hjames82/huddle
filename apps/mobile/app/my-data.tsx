import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { DATAIO_ACTIVE_STATUSES } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Button, ErrorText, Notice, SectionTitle, Text } from '../src/components/ui';
import { JobRow, useDataioJobs } from '../src/components/DataioBits';
import { readable } from '../src/layout/adaptive';

/** You → Your data: "Download my data" for the current workspace (profile, messages you wrote, your files). */
export default function MyDataScreen() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const { jobs, setJobs } = useDataioJobs(ws.id, 'personal_export');
  const [err, setErr] = useState<string | null>(null);
  const active = jobs?.some((j) => DATAIO_ACTIVE_STATUSES.includes(j.status));
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ paddingBottom: 40 }, readable()]}>
      <View style={{ padding: 16, gap: 12 }}>
        <Text style={{ fontSize: 15, lineHeight: 21 }}>
          {`A ZIP with your profile, every message you wrote in ${ws.name}, your reactions and the files you uploaded. It’s prepared in the background and we’ll email you when it’s ready.`}
        </Text>
        <Button
          title={active ? 'Preparing…' : 'Prepare my archive'}
          icon="archive"
          disabled={!!active}
          onPress={() =>
            api.startPersonalExport(ws.id).then(
              (r) => (setJobs((l) => [r.job, ...(l ?? [])]), setErr(null)),
              (e) => setErr(errorMessage(e)),
            )
          }
        />
        <ErrorText>{err}</ErrorText>
      </View>
      {jobs && jobs.length > 0 ? (
        <>
          <SectionTitle>Archives</SectionTitle>
          {jobs.slice(0, 5).map((j) => (
            <JobRow key={j.id} wid={ws.id} job={j} onError={setErr} />
          ))}
        </>
      ) : null}
      <View style={{ padding: 16 }}>
        <Notice icon="clock">Downloads work for 7 days. Tap a finished archive to download it.</Notice>
      </View>
    </ScrollView>
  );
}
