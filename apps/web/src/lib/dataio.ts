import { useCallback, useEffect, useState } from 'react';
import type { DataioJob, DataioJobKind } from '@huddle/shared';
import { api, errMsg, tokenStore } from './api';
import { useSocketEvent } from '../state/socket';

/** Jobs of one kind in a workspace, kept live by `dataio.job` events. */
export function useDataioJobs(wid: string, kind: DataioJobKind) {
  const [jobs, setJobs] = useState<DataioJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(
    () =>
      api.listDataioJobs(wid, kind).then(
        (r) => setJobs(r.jobs),
        (e) => setError(errMsg(e)),
      ),
    [wid, kind],
  );
  useEffect(() => {
    setJobs(null);
    reload();
  }, [reload]);
  useSocketEvent('dataio.job', ({ workspaceId, job }) => {
    if (workspaceId !== wid || job.kind !== kind) return;
    setJobs((list) => {
      const rest = (list ?? []).filter((j) => j.id !== job.id);
      return [job, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    });
  });
  const upsert = (job: DataioJob) => setJobs((list) => [job, ...(list ?? []).filter((j) => j.id !== job.id)]);
  const remove = (id: string) => setJobs((list) => (list ?? []).filter((j) => j.id !== id));
  return { jobs, error, reload, upsert, remove };
}

/** Download a finished export through a short-lived signed link (the browser streams it to disk). */
export async function downloadJob(wid: string, id: string) {
  const { url } = await api.dataioDownloadLink(wid, id);
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Fetch an authenticated file (e.g. a channel CSV) and save it. */
export async function saveAuthed(url: string, filename: string) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${tokenStore.get()}` } });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message ?? res.statusText);
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** Upload with progress (fetch can't report upload progress). */
export function uploadWithProgress(wid: string, file: File, onProgress: (fraction: number) => void): Promise<DataioJob> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${api.baseUrl}/api/w/${wid}/dataio/imports`);
    const token = tokenStore.get();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: any = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* empty */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body.job);
      else reject(new Error(body.message ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('The upload failed. Check your connection and try again.'));
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

export const pct = (done: number, total: number) => (total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0);
