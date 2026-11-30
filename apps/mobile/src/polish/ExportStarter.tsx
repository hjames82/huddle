import React, { useState } from 'react';
import { View } from 'react-native';
import { api, errorMessage } from '../api';
import { Button, ErrorText, Sheet, SwitchRow, Text, useToast } from '../components/ui';
import { useTheme } from '../theme';

/** polish: owners start a workspace export from the phone (all channels, all dates); progress shows below it. */
export function ExportStarter({ wid }: { wid: string }) {
  const t = useTheme();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState(true);
  const [csv, setCsv] = useState(true);
  const [dms, setDms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function start() {
    setBusy(true);
    setErr(null);
    try {
      await api.startWorkspaceExport(wid, { channelIds: [], from: null, to: null, includeCsv: csv, includeFiles: files, includeDirectMessages: dms });
      setOpen(false);
      toast('Export started. We’ll email you when it’s ready.', 'download');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
        <Button kind="secondary" icon="download" title="Export workspace data" onPress={() => setOpen(true)} />
      </View>
      <Sheet visible={open} onClose={() => setOpen(false)} title="Export workspace data">
        <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20, paddingHorizontal: 20, paddingBottom: 8 }}>
          A Slack-compatible ZIP of every channel you can export, all dates. Pick channels or dates on the web. The download link is emailed to you and shows up here.
        </Text>
        <SwitchRow title="Include files" value={files} onValueChange={setFiles} />
        <SwitchRow title="Include CSV summaries" value={csv} onValueChange={setCsv} />
        <SwitchRow title="Include direct messages" subtitle="Private conversations are included only when you turn this on." value={dms} onValueChange={setDms} />
        <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
          <ErrorText>{err}</ErrorText>
          <Button title="Start export" onPress={start} loading={busy} />
        </View>
      </Sheet>
    </>
  );
}
