import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { router, useIsFocused, useNavigation } from 'expo-router';
import { useAdaptive } from './adaptive';

/**
 * List/detail panes for wide windows (iPhone Duo inner display, landscape, foldables, tablets).
 *
 * On a regular-width window a tab (Conversations, Today, Actions) shows its list on the leading
 * side and the selected conversation or thread on the trailing side; tapping a row selects it
 * instead of pushing a screen. On a compact window (outer display, phones) rows push
 * /channel/[id] and /thread/[id] exactly as before.
 *
 * The selection lives above the tabs so it survives the window resizing:
 *  - wide -> compact (closing the Duo, rotating to portrait): the selection is pushed onto the
 *    stack, so the outer display shows the conversation you were reading (back goes to the list);
 *  - compact -> wide: a conversation pushed from a pane-capable tab (it carries ?pane=<tab>) is
 *    popped and shown in that tab's detail pane.
 */

export type DetailTarget = { kind: 'channel' | 'thread'; id: string; focus?: string };
export type PaneKey = 'home' | 'today' | 'tasks';

export function isPaneKey(v: unknown): v is PaneKey {
  return v === 'home' || v === 'today' || v === 'tasks';
}

export function pathFor(target: DetailTarget, pane?: PaneKey): string {
  const q = [target.focus ? `focus=${encodeURIComponent(target.focus)}` : null, pane ? `pane=${pane}` : null].filter(Boolean).join('&');
  return `/${target.kind}/${target.id}${q ? `?${q}` : ''}`;
}

type Stacks = Partial<Record<PaneKey, DetailTarget[]>>;
type Store = { stacks: Stacks; setStack: (key: PaneKey, stack: DetailTarget[]) => void };

const DetailStore = createContext<Store | null>(null);

export function DetailProvider({ children }: { children: React.ReactNode }) {
  const [stacks, setStacks] = useState<Stacks>({});
  const setStack = useCallback((key: PaneKey, stack: DetailTarget[]) => setStacks((s) => ({ ...s, [key]: stack })), []);
  const value = useMemo(() => ({ stacks, setStack }), [stacks, setStack]);
  return <DetailStore.Provider value={value}>{children}</DetailStore.Provider>;
}

function useDetailStore(): Store {
  const s = useContext(DetailStore);
  if (!s) throw new Error('DetailProvider missing');
  return s;
}

/** Provided by a pane-capable list (TwoPane): which tab it is and whether it shows the detail beside it. */
export type PaneHost = {
  key: PaneKey;
  wide: boolean;
  stack: DetailTarget[];
  /** Show `target` as the detail (replacing what was there). */
  open: (target: DetailTarget) => void;
  /** Open `target` on top of the current detail (a thread from its channel). */
  push: (target: DetailTarget) => void;
  /** Go back one level in the detail; closes it at the root. */
  pop: () => void;
  /** Patch the top target (e.g. drop the focus after "Jump to recent"). */
  updateTop: (patch: Partial<DetailTarget>) => void;
  clear: () => void;
};

const PaneHostContext = createContext<PaneHost | null>(null);
/** Set inside the detail pane only: screens rendered there act on the pane instead of the router. */
const InDetailPane = createContext<{ depth: number } | null>(null);

export function usePaneHostState(key: PaneKey, wide: boolean): PaneHost {
  const { stacks, setStack } = useDetailStore();
  const stack = stacks[key] ?? [];
  const ref = useRef(stack);
  ref.current = stack;
  return useMemo(
    () => ({
      key,
      wide,
      stack,
      open: (t) => setStack(key, [t]),
      push: (t) => setStack(key, [...ref.current, t]),
      pop: () => setStack(key, ref.current.slice(0, -1)),
      updateTop: (patch) => {
        const cur = ref.current;
        if (!cur.length) return;
        setStack(key, [...cur.slice(0, -1), { ...cur[cur.length - 1], ...patch }]);
      },
      clear: () => setStack(key, []),
    }),
    [key, wide, stack, setStack],
  );
}

export function PaneHostProvider({ host, children }: { host: PaneHost; children: React.ReactNode }) {
  return <PaneHostContext.Provider value={host}>{children}</PaneHostContext.Provider>;
}

export function DetailPaneScope({ depth, children }: { depth: number; children: React.ReactNode }) {
  const v = useMemo(() => ({ depth }), [depth]);
  return <InDetailPane.Provider value={v}>{children}</InDetailPane.Provider>;
}

/**
 * For a channel/thread view: the pane it is shown in, or null when it is a full screen.
 * `back` pops the pane (null at its root, where there is nothing to go back to).
 */
export function useDetailPane(): (PaneHost & { depth: number; back: (() => void) | null }) | null {
  const host = useContext(PaneHostContext);
  const scope = useContext(InDetailPane);
  if (!host || !scope || !host.wide) return null;
  return { ...host, depth: scope.depth, back: scope.depth > 0 ? host.pop : null };
}

/** What the detail pane beside this list shows (wide windows only), to highlight its row. */
export function useSelectedDetail(): DetailTarget | null {
  const host = useContext(PaneHostContext);
  if (!host?.wide) return null;
  return host.stack[0] ?? null;
}

/**
 * Opens a conversation or thread from a list: in the detail pane when the list has one beside it,
 * otherwise by pushing the screen (tagged with the tab, so it can move into the pane if the window
 * becomes wide). Inside the detail pane, threads stack on top of the conversation.
 */
export function useOpenDetail(): (target: DetailTarget) => void {
  const host = useContext(PaneHostContext);
  const scope = useContext(InDetailPane);
  return useCallback(
    (target: DetailTarget) => {
      if (host?.wide) {
        if (scope && target.kind === 'thread') host.push(target);
        else host.open(target);
        return;
      }
      router.push(pathFor(target, host?.key) as never);
    },
    [host, scope],
  );
}

/**
 * Wide -> compact: push what the pane was showing so the narrow window keeps showing it.
 * Called by TwoPane with its host while its tab is focused.
 */
export function useCollapseIntoStack(host: PaneHost) {
  const focused = useIsFocused();
  const prevWide = useRef(host.wide);
  useEffect(() => {
    const was = prevWide.current;
    prevWide.current = host.wide;
    if (!was || host.wide || !focused || !host.stack.length) return;
    const stack = host.stack;
    host.clear();
    for (const target of stack) router.push(pathFor(target, host.key) as never);
  }, [host.wide]); // eslint-disable-line react-hooks/exhaustive-deps
}

const DETAIL_ROUTES: Record<string, DetailTarget['kind']> = { 'channel/[id]': 'channel', 'thread/[id]': 'thread' };

/**
 * Compact -> wide, for the /channel/[id] and /thread/[id] routes: when this screen (and any
 * channel/thread screens under it) was pushed from a pane-capable tab, pop back to the tab and
 * show them in its detail pane instead of a full-width screen.
 */
export function useAdoptIntoPane(pane: string | undefined) {
  const { wide } = useAdaptive();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const { setStack } = useDetailStore();
  const done = useRef(false);
  useEffect(() => {
    if (!wide || !focused || done.current || !isPaneKey(pane)) return;
    const state = navigation.getState() as { index: number; routes: { name: string; params?: Record<string, string | undefined> }[] } | undefined;
    if (!state) return;
    const tabs = state.routes.findIndex((r) => r.name === '(tabs)');
    if (tabs < 0 || tabs >= state.index) return;
    const above = state.routes.slice(tabs + 1, state.index + 1);
    const targets: DetailTarget[] = [];
    for (const r of above) {
      const kind = DETAIL_ROUTES[r.name];
      if (!kind || r.params?.pane !== pane || !r.params?.id) return; // something else is in between
      targets.push({ kind, id: r.params.id, focus: r.params.focus || undefined });
    }
    done.current = true;
    setStack(pane, targets);
    router.dismiss(above.length);
  }, [wide, focused, pane]); // eslint-disable-line react-hooks/exhaustive-deps
}
