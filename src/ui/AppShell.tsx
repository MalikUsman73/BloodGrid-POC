import { useEffect, useState, type ComponentType, type SVGProps } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useApp } from '../state/AppContext';
import { useSession } from '../state/Session';
import { IconDrop, IconInbox, IconLogout } from './icons';

export interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  end?: boolean;
}

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';

export function Brand({ to = '/' }: { to?: string }) {
  return (
    <NavLink to={to} className="brand" aria-label="BloodGrid home">
      <span className="mark"><IconDrop /></span>
      BloodGrid
    </NavLink>
  );
}

/** How many notifications are unread. Checked on load and every 30 seconds. */
function useUnread(enabled: boolean): number {
  const { repo, ready } = useApp();
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled || !ready) return;
    let live = true;
    const check = () => repo.myNotifications().then((n) => { if (live) setCount(n.filter((x) => !x.read).length); }).catch(() => undefined);
    void check();
    const timer = setInterval(() => void check(), 30_000);
    return () => { live = false; clearInterval(timer); };
  }, [enabled, ready, repo]);
  return count;
}

function Bell({ to, count }: { to: string; count: number }) {
  return (
    <Link className="btn sm" to={to} aria-label={count ? `Notifications, ${count} unread` : 'Notifications'}>
      <IconInbox />
      {count > 0 ? count : null}
    </Link>
  );
}

/** The signed-in frame: sidebar on desktop, top bar and bottom tabs on a phone. */
export function AppShell({ items, roleLabel, inboxTo }: { items: NavItem[]; roleLabel: string; inboxTo?: string }) {
  const { profile, signOut } = useSession();
  const { mode, offlineReason } = useApp();
  const unread = useUnread(Boolean(inboxTo));
  const navigate = useNavigate();

  async function leave() {
    await signOut();
    navigate('/', { replace: true });
  }

  const name = profile?.fullName ?? '';
  return (
    <div className="shell">
      <a className="skip-link" href="#content">Skip to content</a>
      <aside className="sidebar">
        <Brand />
        <div className="sb-label">{roleLabel}</div>
        <nav className="sb-nav" aria-label="Main">
          {items.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className="sb-link">
              <Icon />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="sb-foot">
          <div className="sb-mode" title={offlineReason ?? undefined}>
            <i className={mode === 'local' ? 'off' : ''} />
            {mode === 'supabase' ? 'Live data · secure connection' : 'Demo mode · data stays in this browser'}
          </div>
          <div className="user-chip">
            <span className="avatar" aria-hidden="true">{initials(name)}</span>
            <div className="who">
              <b>{name}</b>
              <span>{roleLabel}</span>
            </div>
          </div>
          <button className="sb-signout" onClick={() => void leave()}>
            <IconLogout />
            Sign out
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="top-bar">
          <span className="top-user">Signed in as <b>{name}</b> · {roleLabel}</span>
          {inboxTo && <Bell to={inboxTo} count={unread} />}
          <button className="btn sm" onClick={() => void leave()}>
            <IconLogout />
            Sign out
          </button>
        </header>
        <header className="mobile-bar">
          <Brand />
          {inboxTo && <Bell to={inboxTo} count={unread} />}
          <button className="mobile-signout" onClick={() => void leave()}>
            <IconLogout />
            Sign out
          </button>
        </header>
        <main className="content" id="content" tabIndex={-1}>
          <Outlet />
        </main>
        <nav className="bottom-nav" aria-label="Main">
          {items.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end}>
              <Icon />
              {label}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  );
}
