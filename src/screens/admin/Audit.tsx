import { useState } from 'react';
import { ALGORITHMS, formatDate } from '../../lib/labels';
import { useApp } from '../../state/AppContext';
import { PageHeader } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { LoadState, useLoad } from './shared';

type Tab = 'actions' | 'matching';

const label = (action: string) => action.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Who changed what, and how each donor selection was made. */
export function Audit() {
  const { repo } = useApp();
  const [tab, setTab] = useState<Tab>('actions');
  const actions = useLoad(() => repo.adminActions());
  const matching = useLoad(() => repo.adminMatchAudit());
  const state = tab === 'actions'
    ? LoadState({ error: actions.error, data: actions.data, reload: actions.reload })
    : LoadState({ error: matching.error, data: matching.data, reload: matching.reload });

  return (
    <>
      <PageHeader title="Audit log" subtitle="Every administrator action is kept with its note. Every matching run keeps the numbers behind the choice." />
      <section className="card">
        <div className="tabs" role="tablist" aria-label="Audit">
          <button role="tab" aria-selected={tab === 'actions'} onClick={() => setTab('actions')}>Admin actions<span className="count">{actions.data?.length ?? 0}</span></button>
          <button role="tab" aria-selected={tab === 'matching'} onClick={() => setTab('matching')}>Matching runs<span className="count">{matching.data?.length ?? 0}</span></button>
        </div>
        {state ? state : tab === 'actions' ? (
          actions.data && actions.data.length > 0 ? (
            <div className="table-wrap">
              <table className="cards">
                <thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Target</th><th>Note</th></tr></thead>
                <tbody>
                  {actions.data.map((a) => (
                    <tr key={a.id}>
                      <td data-label="When">{formatDate(a.createdAt)}</td>
                      <td data-label="Admin">{a.adminName || '—'}</td>
                      <td data-label="Action"><b>{label(a.action)}</b>{a.detail.to ? <span className="cell-sub"> · {String(a.detail.from)} to {String(a.detail.to)}</span> : null}</td>
                      <td data-label="Target"><span className="cell-sub">{a.targetType}</span> {a.targetId}</td>
                      <td data-label="Note">{String(a.detail.note ?? '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState title="No admin actions yet">Role changes, flags, suspensions, cancellations and blood bank edits appear here.</EmptyState>
        ) : matching.data && matching.data.length > 0 ? (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>When</th><th>Request</th><th>Algorithm</th><th className="r">Pool</th><th className="r">Eligible</th><th className="r">Front</th><th className="r">Sets checked</th></tr></thead>
              <tbody>
                {matching.data.map((m) => (
                  <tr key={m.id}>
                    <td data-label="When">{formatDate(m.createdAt)}</td>
                    <td data-label="Request"><b>{m.requestCode}</b></td>
                    <td data-label="Algorithm">{(ALGORITHMS as Record<string, { label: string }>)[m.algorithm]?.label ?? m.algorithm}<span className="cell-sub"> · engine {m.engineVersion}</span></td>
                    <td className="r num" data-label="Pool">{m.poolSize}</td>
                    <td className="r num" data-label="Eligible">{m.eligibleSize}</td>
                    <td className="r num" data-label="Front">{m.frontSize}</td>
                    <td className="r num" data-label="Sets checked">{m.evaluated}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState title="No matching runs yet">A run is recorded each time a round of donors is chosen.</EmptyState>}
      </section>
    </>
  );
}
