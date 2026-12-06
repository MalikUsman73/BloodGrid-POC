import { useSearchParams } from 'react-router-dom';
import type { ReviewCase } from '../../data';
import { formatDate } from '../../lib/labels';
import { useApp } from '../../state/AppContext';
import { CaseTable } from '../reviewer/Queue';
import { Badge, PageHeader } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { LoadState, useLoad } from './shared';

type Tab = 'cases' | 'reports';

/** The two ways a request comes to a person: held by the risk score, or reported by donors. */
export function Safety() {
  const { repo } = useApp();
  const [params, setParams] = useSearchParams();
  // The tab lives in the address, so a link, the back button and a refresh all land on the same one.
  const tab: Tab = params.get('tab') === 'reports' ? 'reports' : 'cases';
  const cases = useLoad<ReviewCase[]>(() => repo.listReviewCases());
  const reports = useLoad(() => repo.adminReports());
  const open = cases.data?.filter((c) => c.status === 'Open').length ?? 0;

  const pick = (t: Tab) => {
    setParams(t === 'cases' ? {} : { tab: t }, { replace: true });
  };
  const state = tab === 'cases' ? LoadState({ error: cases.error, data: cases.data, reload: cases.reload }) : LoadState({ error: reports.error, data: reports.data, reload: reports.reload });

  return (
    <>
      <PageHeader title="Safety" subtitle="Administrators work the same review cases as reviewers, and can read what donors have reported." />
      <section className="card">
        <div className="tabs" role="tablist" aria-label="Safety">
          <button role="tab" aria-selected={tab === 'cases'} onClick={() => pick('cases')}>Review cases<span className="count">{open} open</span></button>
          <button role="tab" aria-selected={tab === 'reports'} onClick={() => pick('reports')}>Donor reports<span className="count">{reports.data?.length ?? 0}</span></button>
        </div>
        {state ? state : tab === 'cases' ? (
          cases.data && cases.data.length > 0
            ? <CaseTable cases={cases.data} base="/admin/safety" />
            : <EmptyState title="Nothing to review">Requests land here when their risk score is high or donors report them.</EmptyState>
        ) : reports.data && reports.data.length > 0 ? (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Request</th><th>Kind</th><th>What the donor wrote</th><th>When</th></tr></thead>
              <tbody>
                {reports.data.map((r) => (
                  <tr key={r.id}>
                    <td data-label="Request"><b>{r.requestCode}</b></td>
                    <td data-label="Kind"><Badge tone={r.kind === 'Suspected fraud' || r.kind === 'Asked for payment' ? 'bad' : 'neutral'}>{r.kind}</Badge></td>
                    <td data-label="What the donor wrote">{r.note}</td>
                    <td data-label="When">{formatDate(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState title="No reports">Donors can report a request they were asked about. The donor is never named.</EmptyState>
        )}
      </section>
    </>
  );
}
