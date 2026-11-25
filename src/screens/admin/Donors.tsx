import { useMemo, useState } from 'react';
import type { AdminDonor } from '../../data';
import { useApp } from '../../state/AppContext';
import { Badge, Button, GroupChip, PageHeader, Select } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { useToast } from '../../ui/Toast';
import { LoadState, matches, NoteDialog, useLoad } from './shared';

type Filter = 'all' | 'available' | 'off' | 'accounts';

/** The donor pool. Donors carry a code, blood group, sector and history, and nothing that identifies a person. */
export function Donors() {
  const { repo } = useApp();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => repo.adminDonors());
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [target, setTarget] = useState<AdminDonor | null>(null);

  const rows = useMemo(
    () => (data ?? []).filter((d) =>
      (filter === 'all' || (filter === 'available' && d.available) || (filter === 'off' && !d.available) || (filter === 'accounts' && d.hasAccount)) &&
      matches(query, d.code, d.group, d.sector)),
    [data, query, filter],
  );
  const state = LoadState({ error, data, reload });
  if (state) return <>{state}</>;

  return (
    <>
      <PageHeader title="Donors" subtitle={`${data?.length ?? 0} donors in the pool. Switching one off keeps them out of every match until they switch back on.`} />
      <section className="card">
        <div className="toolbar">
          <input className="input grow" type="search" placeholder="Search code, group or sector" aria-label="Search donors" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Select aria-label="Filter donors" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">All donors</option>
            <option value="available">Available</option>
            <option value="off">Switched off</option>
            <option value="accounts">With an account</option>
          </Select>
        </div>
        {rows.length === 0 ? (
          <EmptyState title="No donors match">Try a different search.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Donor</th><th>Group</th><th>Sector</th><th>Last gift</th><th className="r">Accepted</th><th className="r">Asked</th><th className="r">Contacts (30 d)</th><th>Status</th><th /></tr></thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id}>
                    <td data-label="Donor"><span className="cell-title">{d.code}</span>{d.hasAccount && <span className="cell-sub"> · has an account</span>}</td>
                    <td data-label="Group"><GroupChip group={d.group} /></td>
                    <td data-label="Sector">{d.sector}</td>
                    <td data-label="Last gift">{d.lastDonationDate}</td>
                    <td className="r num" data-label="Accepted">{d.accepted}</td>
                    <td className="r num" data-label="Asked">{d.received}</td>
                    <td className="r num" data-label="Contacts (30 d)">{d.contacts30d}</td>
                    <td data-label="Status">{d.onHold ? <Badge tone="info">Held by a request</Badge> : d.available ? <Badge tone="ok">Available</Badge> : <Badge>Switched off</Badge>}</td>
                    <td><div className="row-actions"><Button size="sm" onClick={() => setTarget(d)}>{d.available ? 'Switch off' : 'Switch on'}</Button></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {target && (
        <NoteDialog
          title={`${target.available ? 'Switch off' : 'Switch on'} ${target.code}`} confirmLabel={target.available ? 'Switch off' : 'Switch on'} onClose={() => setTarget(null)}
          description={target.available ? 'The donor is taken out of the pool. They can switch themselves back on if they have an account.' : 'The donor goes back into the pool.'}
          onConfirm={async (note) => {
            await repo.adminSetDonorAvailable(target.id, !target.available, note);
            setTarget(null);
            toast.success(`${target.code} is now ${target.available ? 'switched off' : 'available'}.`);
            await reload();
          }}
        />
      )}
    </>
  );
}
