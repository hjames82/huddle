import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Platform } from 'react-native';
import { webUrl } from '../config';
import { errorMessage } from '../api';
import { ListRow } from '../ui/primitives';

/** polish: a row that opens the matching web page (for the parts that stay web-only). */
export function ManageOnWeb({ path, title = 'Manage on the web', subtitle }: { path: string; title?: string; subtitle?: string }) {
  return <ListRow icon="external-link" title={title} subtitle={subtitle ?? `Opens ${webUrl().replace(/^https?:\/\//, '')} in your browser`} onPress={() => void Linking.openURL(`${webUrl()}${path}`)} accessibilityLabel={`${title}, opens in the browser`} />;
}

/** Load once (and on demand), with the error as text. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await fn());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, setData, error, setError, reload };
}

/** Image picked with expo-image-picker → a FormData file part (web blob or native descriptor). */
export async function formFile(form: FormData, field: string, a: { uri: string; fileName?: string | null; mimeType?: string | null; file?: File }, fallbackName: string) {
  if (Platform.OS === 'web') {
    const blob = a.file ?? (await (await fetch(a.uri)).blob());
    form.append(field, blob, a.fileName ?? fallbackName);
  } else {
    form.append(field, { uri: a.uri, name: a.fileName ?? fallbackName, type: a.mimeType ?? 'image/png' } as unknown as Blob);
  }
}
