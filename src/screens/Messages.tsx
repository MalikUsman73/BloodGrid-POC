import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApp } from '../state/AppContext';
import { Alert, Button, GroupChip, PageHeader, TextInput } from '../ui/kit';
import { EmptyState } from '../ui/States';
import { LoadState, useLoad } from './admin/shared';

/** Conversations with the donor or seeker on each accepted offer. */
export function Conversations({ base }: { base: string }) {
  const { repo } = useApp();
  const { data, error, reload } = useLoad(() => repo.myConversations());
  const state = LoadState({ error, data, reload });
  if (state || !data) return <>{state}</>;
  return (
    <>
      <PageHeader title="Messages" subtitle="You can message each other once a donor has accepted. Only first names are shown." />
      <section className="card">
        {data.length === 0 ? (
          <EmptyState title="No conversations yet">A conversation opens when a donor accepts a request.</EmptyState>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {data.map((c) => (
              <li key={c.id} style={{ padding: '14px 20px', borderBottom: '1px solid var(--border, #e5e7eb)' }}>
                <Link to={`${base}/messages/${c.id}`}>
                  <b>{c.otherName}</b> · request {c.requestCode} <GroupChip group={c.group} />{!c.open && ' · closed'}
                </Link>
                <div style={{ color: 'var(--muted, #6b7280)' }}>{c.lastMessage ? `${c.lastMine ? 'You: ' : ''}${c.lastMessage}` : 'No messages yet.'}</div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/** One conversation. It refreshes every 10 seconds while open. */
export function Conversation({ base }: { base: string }) {
  const { id = '' } = useParams();
  const { repo, ready } = useApp();
  const { data, error, reload } = useLoad(() => repo.listMessages(id));
  const list = useLoad(() => repo.myConversations());
  const [text, setText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(() => void reload(), 10_000);
    return () => clearInterval(timer);
  }, [ready, reload]);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: 'end' }); }, [data?.length]);

  const state = LoadState({ error, data, reload });
  if (state || !data) return <>{state}</>;
  const meta = list.data?.find((c) => c.id === id);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setFormError(null);
    try {
      await repo.sendMessage(id, text);
      setText('');
      await reload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not send.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title={meta ? `${meta.otherName} · request ${meta.requestCode}` : 'Conversation'}
        subtitle="Keep to the donation. Do not share payment details; BloodGrid never asks for money."
        actions={<Link className="btn" to={`${base}/messages`}>All messages</Link>}
      />
      <section className="card">
        <div className="card-body stack" aria-live="polite" style={{ minHeight: 200 }}>
          {data.length === 0 && <p className="hint">No messages yet. Say hello and agree a time.</p>}
          {data.map((m) => (
            <div key={m.id} style={{ alignSelf: m.mine ? 'flex-end' : 'flex-start', maxWidth: '80%', background: m.mine ? 'var(--brand-soft, #fde8e8)' : 'var(--surface-2, #f3f4f6)', padding: '8px 12px', borderRadius: 10 }}>
              <div>{m.body}</div>
              <div style={{ fontSize: 11, opacity: 0.7 }}>{new Date(m.createdAt).toLocaleString()}</div>
            </div>
          ))}
          <div ref={bottom} />
        </div>
        {meta && !meta.open ? (
          <div className="card-body"><Alert tone="info" title="This conversation is closed">It stays readable, but no new messages can be sent.</Alert></div>
        ) : (
          <form className="card-body" onSubmit={(e) => void send(e)} noValidate style={{ display: 'flex', gap: 8 }}>
            <TextInput aria-label="Message" value={text} maxLength={500} placeholder="Write a message" onChange={(e) => setText(e.target.value)} style={{ flex: 1 }} />
            <Button type="submit" variant="primary" loading={busy}>Send</Button>
          </form>
        )}
        {formError && <div className="card-body"><Alert tone="bad" title="Not sent">{formError}</Alert></div>}
      </section>
    </>
  );
}
