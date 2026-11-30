import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { NewChannelModal, NewDmModal, InviteModal } from '../components/Dialogs';
import { ProfileModal } from '../components/ProfileModal';
import { InviteClientModal, NewClientChannelModal } from '../components/clients/ClientBits';

type Dialog = 'channel' | 'dm' | 'invite' | 'profile' | 'client' | 'clientChannel' | null;

interface ShellState {
  openDialog: (d: Exclude<Dialog, null>) => void;
  /** Phone layout: the rail + sidebar slide-over. */
  drawerOpen: boolean;
  setDrawerOpen: (v: boolean) => void;
}

const Ctx = createContext<ShellState>({ openDialog: () => {}, drawerOpen: false, setDrawerOpen: () => {} });

/** App-shell UI state: the global "new message / channel / invite / edit profile" dialogs and the phone drawer. */
export function ShellProvider({ children }: { children: ReactNode }) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const loc = useLocation();
  // Navigating closes the phone drawer.
  useEffect(() => setDrawerOpen(false), [loc.pathname]);
  const openDialog = useCallback((d: Exclude<Dialog, null>) => {
    setDrawerOpen(false);
    setDialog(d);
  }, []);
  const value = useMemo(() => ({ openDialog, drawerOpen, setDrawerOpen }), [openDialog, drawerOpen]);
  const close = () => setDialog(null);
  return (
    <Ctx.Provider value={value}>
      {children}
      {dialog === 'channel' && <NewChannelModal onClose={close} />}
      {dialog === 'dm' && <NewDmModal onClose={close} />}
      {dialog === 'invite' && <InviteModal onClose={close} />}
      {dialog === 'profile' && <ProfileModal onClose={close} />}
      {dialog === 'client' && <InviteClientModal onClose={close} />}
      {dialog === 'clientChannel' && <NewClientChannelModal onClose={close} />}
    </Ctx.Provider>
  );
}

export const useShell = () => useContext(Ctx);
