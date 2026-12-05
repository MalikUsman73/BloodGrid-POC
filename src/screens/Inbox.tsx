import { Link } from 'react-router-dom';
import { useApp } from '../state/AppContext';
import { Button, PageHeader } from '../ui/kit';
import { EmptyState } from '../ui/States';
import { LoadState, useLoad } from './admin/shared';

/** Notifications for any signed-in account: requests, acceptances, thank-yous and blood bank campaigns. */
export function Inbox() {
  const { repo } = useApp();
  const { data, error, reload } = useLoad(() => repo.myNotifications());
  const state = LoadState({ error, data, reload });
  if (state || !data) return <>{state}</>;
  const unread = data.filter((n) => !n.read).length;

  async function markAll() {
    await repo.markNotificationsRead();
    await reload();
  }
  async function open(id: string, read: boolean) {
    if (!read) {
      await repo.markNotificationsRead(id);
      await reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle={unread ? `${unread} unread` : 'You are up to date.'}
        actions={unread ? <Button onClick={() => void markAll()}>Mark all read</Button> : undefined}
      />
      <section className="card">
        {data.length === 0 ? (
          <EmptyState title="Nothing yet">When a donor is asked, a request is accepted, or a blood bank sends a campaign, it shows up here.</EmptyState>
        ) : (
          <ul className="list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {data.map((n) => (
              <li key={n.id} style={{ padding: '14px 20px', borderBottom: '1px solid var(--border, #e5e7eb)', fontWeight: n.read ? 400 : 600 }}>
                <div>{n.title}</div>
                <div style={{ fontWeight: 400, color: 'var(--muted, #6b7280)' }}>{n.body}</div>
                <div style={{ fontWeight: 400, fontSize: 12, marginTop: 4 }}>
                  {new Date(n.createdAt).toLocaleString()}
                  {n.link && <> · <Link to={n.link} onClick={() => void open(n.id, n.read)}>Open</Link></>}
                  {!n.read && <> · <button className="btn ghost sm" onClick={() => void open(n.id, false)}>Mark read</button></>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
