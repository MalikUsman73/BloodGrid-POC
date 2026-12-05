import { useMemo, useState } from 'react';
import type { AdminRequest, RequestStatus } from '../../data';
import { formatDate, requestTone, STATUS_LABEL, verificationTone } from '../../lib/labels';
import { useApp } from '../../state/AppContext';
import { Badge, Button, GroupChip, PageHeader, Select } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { useToast } from '../../ui/Toast';
import { LoadState, matches, NoteDialog, useLoad } from './shared';

/** Every live request, whoever raised it. An administrator can close one that should not go on. */
export function Requests() {
  const { repo } = useApp();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => repo.adminRequests());
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | RequestStatus>('all');
  const [cancelling, setCancelling] = useState<AdminRequest | null>(null);

  const rows = useMemo(
    () => (data ?? []).filter((r) => (status === 'all' || r.status === status) && matches(query, r.code, r.requesterName, r.sector, r.recipientGroup)),
    [data, query, status],
  );
  const state = LoadState({ error, data, reload });
  if (state) return <>{state}</>;

  return (
    <>
      <PageHeader title="Requests" subtitle="Patient names and prescriptions are not shown here. A reviewer sees those on a held case." />
      <section className="card">
        <div className="toolbar">
          <input className="input grow" type="search" placeholder="Search code, requester, group or sector" aria-label="Search requests" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as 'all' | RequestStatus)}>
            <option value="all">All statuses</option>
            {(Object.keys(STATUS_LABEL) as RequestStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </Select>
        </div>
        {rows.length === 0 ? (
          <EmptyState title="No requests">Nothing matches, or no one has raised a request yet.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Request</th><th>Needs</th><th>Urgency</th><th>Status</th><th>Checks</th><th className="r">Risk</th><th className="r">Round</th><th>Raised</th><th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td data-label="Request"><div className="cell-title">{r.code}</div><div className="cell-sub">{r.requesterName || 'Unknown'}</div></td>
                    <td data-label="Needs"><GroupChip group={r.recipientGroup} /> <span className="cell-sub">{r.units} {r.units === 1 ? 'unit' : 'units'} · {r.sector}</span></td>
                    <td data-label="Urgency">{r.urgency}</td>
                    <td data-label="Status"><Badge tone={requestTone(r.status)}>{STATUS_LABEL[r.status]}</Badge></td>
                    <td data-label="Checks"><Badge tone={verificationTone(r.verification)} plain>{r.verification}</Badge>{r.review && <span className="cell-sub"> · review {r.review.toLowerCase()}</span>}</td>
                    <td className="r num" data-label="Risk">{r.riskScore}</td>
                    <td className="r num" data-label="Round">{r.round}</td>
                    <td data-label="Raised">{formatDate(r.createdAt)}</td>
                    <td>{r.status !== 'Cancelled' && <div className="row-actions"><Button size="sm" variant="danger" onClick={() => setCancelling(r)}>Cancel</Button></div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {cancelling && (
        <NoteDialog
          title={`Cancel ${cancelling.code}`} confirmLabel="Cancel request" danger onClose={() => setCancelling(null)}
          description="Donors who were asked are released. A request with a confirmed donation cannot be cancelled."
          onConfirm={async (note) => {
            await repo.adminCancelRequest(cancelling.id, note);
            setCancelling(null);
            toast.success(`${cancelling.code} cancelled.`);
            await reload();
          }}
        />
      )}
    </>
  );
}
