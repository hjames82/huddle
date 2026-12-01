import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import type { HSocket } from '../state/socket';

export type SyncStatus = 'connecting' | 'synced' | 'offline' | 'error';

const toU8 = (x: unknown) => (x instanceof Uint8Array ? x : new Uint8Array(x as ArrayBuffer));

/**
 * Yjs provider over Broken's existing Socket.IO connection (no extra websocket server).
 * Join = sync step 1/2: we send our state vector, the server answers with what we're missing
 * plus its own state vector, and we send back what it's missing. After that every local update
 * is pushed and every remote one applied. Awareness (cursors, names, colours) is relayed only.
 * Reconnects re-run the join, so offline edits are merged when the connection comes back.
 */
export class SocketYProvider {
  readonly awareness: Awareness;
  status: SyncStatus = 'connecting';
  canEdit = false;
  error: string | null = null;
  private listeners = new Set<() => void>();
  private destroyed = false;

  constructor(
    readonly doc: Y.Doc,
    private socket: HSocket,
    private workspaceId: string,
    private canvasId: string,
  ) {
    this.awareness = new Awareness(doc);
    doc.on('update', this.onDocUpdate);
    this.awareness.on('update', this.onAwarenessUpdate);
    socket.on('canvas.update', this.onRemoteUpdate);
    socket.on('canvas.awareness', this.onRemoteAwareness);
    socket.on('connect', this.join);
    socket.on('disconnect', this.onDisconnect);
    if (socket.connected) this.join();
    else this.set('offline');
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private set(status: SyncStatus, error: string | null = null) {
    this.status = status;
    this.error = error;
    this.listeners.forEach((f) => f());
  }

  private join = () => {
    if (this.destroyed) return;
    this.set('connecting');
    this.socket.emit('canvas.join', { workspaceId: this.workspaceId, canvasId: this.canvasId, stateVector: Y.encodeStateVector(this.doc) }, (r) => {
      if (this.destroyed) return;
      if (!r.ok) return this.set('error', r.error ?? 'Could not open the canvas');
      this.canEdit = !!r.canEdit;
      if (r.update) Y.applyUpdate(this.doc, toU8(r.update), this);
      // Send whatever the server doesn't have yet (edits made while offline).
      if (this.canEdit && r.stateVector) {
        const mine = Y.encodeStateAsUpdate(this.doc, toU8(r.stateVector));
        if (mine.byteLength > 2) this.socket.emit('canvas.update', { canvasId: this.canvasId, update: mine });
      }
      this.set('synced');
      this.broadcastAwareness();
    });
  };

  private onDisconnect = () => this.set('offline');

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this || !this.canEdit || this.status !== 'synced') return;
    this.socket.emit('canvas.update', { canvasId: this.canvasId, update }, (r) => {
      if (!r.ok && r.error) this.set('error', r.error);
    });
  };

  private onRemoteUpdate = (p: { canvasId: string; update: Uint8Array }) => {
    if (p.canvasId === this.canvasId) Y.applyUpdate(this.doc, toU8(p.update), this);
  };

  private lastEcho = 0;
  private onRemoteAwareness = (p: { canvasId: string; update: Uint8Array }) => {
    if (p.canvasId !== this.canvasId) return;
    const before = new Set(this.awareness.getStates().keys());
    applyAwarenessUpdate(this.awareness, toU8(p.update), this);
    // Someone new: tell them who we are (throttled), so cursors show up straight away.
    const fresh = [...this.awareness.getStates().keys()].some((k) => !before.has(k));
    if (fresh && Date.now() - this.lastEcho > 1000) {
      this.lastEcho = Date.now();
      this.broadcastAwareness();
    }
  };

  private onAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin === this) return;
    const changed = [...added, ...updated, ...removed];
    if (!changed.length || this.status !== 'synced') return;
    this.socket.emit('canvas.awareness', { canvasId: this.canvasId, update: encodeAwarenessUpdate(this.awareness, changed) });
  };

  private broadcastAwareness() {
    if (this.awareness.getLocalState() === null) return;
    this.socket.emit('canvas.awareness', { canvasId: this.canvasId, update: encodeAwarenessUpdate(this.awareness, [this.doc.clientID]) });
  }

  destroy() {
    if (this.destroyed) return;
    removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
    this.destroyed = true;
    this.doc.off('update', this.onDocUpdate);
    this.awareness.off('update', this.onAwarenessUpdate);
    this.socket.off('canvas.update', this.onRemoteUpdate);
    this.socket.off('canvas.awareness', this.onRemoteAwareness);
    this.socket.off('connect', this.join);
    this.socket.off('disconnect', this.onDisconnect);
    this.socket.emit('canvas.leave', { canvasId: this.canvasId });
    this.awareness.destroy();
  }
}
