import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ReviewCase } from '../../data';
import { formatDate } from '../../lib/labels';
import { useApp } from '../../state/AppContext';
import { Badge, PageHeader } from '../../ui/kit';
import { EmptyState, ErrorState, Loading } from '../../ui/States';

const tone = (s: ReviewCase['status']) => (s === 'Open' ? 'warn' : s === 'Cleared' ? 'ok' : 'bad');

export function CaseTable({ cases, base }: { cases: ReviewCase[]; base: string }) {
  return (
    <div className="table-wrap">
    <table className="cards">
      <thead><tr><th>Request</th><th>Why</th><th>Risk</th><th>Urgency</th><th>Opened</th><th>Status</th></tr></thead>
      <tbody>
        {cases.map((c) => (
          <tr key={c.id}>
            <td data-label="Request"><Link to={`${base}/cases/${c.id}`}><b>{c.requestCode}</b></Link></td>
            <td data-label="Why">{c.source === 'Donor report' ? 'Donor reports: ' : ''}{c.reason}</td>
            <td className="num" data-label="Risk">{c.riskScore}</td>
            <td data-label="Urgency">{c.urgency}</td>
            <td data-label="Opened">{formatDate(c.createdAt)}</td>
            <td data-label="Status"><Badge tone={tone(c.status)}>{c.status}</Badge></td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

/** Requests held for a person: held by the risk score, or reported by donors. Open cases first. */
export function Queue() {
  const { repo, ready } = useApp();
  const [cases, setCases] = useState<ReviewCase[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setCases(await repo.listReviewCases());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the review queue.');
    }
  }, [repo]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!cases) return <section className="card"><Loading rows={5} /></section>;
  const open = cases.filter((c) => c.status === 'Open');

  return (
    <>
      <PageHeader
        title="Review queue"
        subtitle={`${open.length} ${open.length === 1 ? 'request is' : 'requests are'} waiting. Donors are not asked about a held request until a reviewer clears it.`}
      />
      {cases.length === 0 ? (
        <section className="card"><EmptyState title="Nothing to review">Requests land here when their risk score is high or donors report them.</EmptyState></section>
      ) : (
        <section className="card">
          <CaseTable cases={cases} base="/reviewer" />
        </section>
      )}
    </>
  );
}
