import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { ReviewDetail, ReviewOutcome } from '../../data';
import { fileSize, formatDate, plural, severityTone } from '../../lib/labels';
import { useApp } from '../../state/AppContext';
import { Alert, Badge, Button, Field, PageHeader, TextInput } from '../../ui/kit';
import { IconChevron } from '../../ui/icons';
import { EmptyState, ErrorState, Loading } from '../../ui/States';
import { useToast } from '../../ui/Toast';
import { findHospital } from '../../workflow';

/** One held request: what was typed, what the document says, the signals, and the decision. */
export function Case({ base = '/reviewer', backLabel = 'Review queue' }: { base?: string; backLabel?: string }) {
  const { id = '' } = useParams();
  const { repo, ready } = useApp();
  const navigate = useNavigate();
  const toast = useToast();
  const [detail, setDetail] = useState<ReviewDetail | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReviewOutcome | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setDetail(await repo.getReviewCase(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this case.');
    }
  }, [repo, id]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  async function decide(outcome: ReviewOutcome) {
    if (note.trim().length < 5) {
      setNoteError('Write a note of at least 5 characters for the record.');
      return;
    }
    setNoteError(null);
    setBusy(outcome);
    try {
      await repo.decideReview(id, outcome, note);
      toast.success(outcome === 'Clear' ? 'Cleared. The seeker can now find donors.' : outcome === 'Fraud' ? 'Refused, and the account is flagged.' : 'Refused.');
      navigate(base);
    } catch (e) {
      setNoteError(e instanceof Error ? e.message : 'The decision could not be saved.');
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (detail === undefined) return <section className="card"><Loading rows={6} /></section>;
  if (detail === null) return <section className="card"><EmptyState title="Case not found">It may have been removed.</EmptyState></section>;

  const rx = detail.prescription;
  const hospital = (h: string) => findHospital(h)?.name ?? h;
  const open = detail.status === 'Open';

  return (
    <>
      <Link to={base} className="crumb"><IconChevron />{backLabel}</Link>
      <PageHeader
        title={<span style={{ display: 'inline-flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>{detail.requestCode}<Badge tone={open ? 'warn' : detail.status === 'Cleared' ? 'ok' : 'bad'}>{detail.status}</Badge></span>}
        subtitle={`${detail.source === 'Donor report' ? 'Reported by donors' : 'Held by the risk score'} · risk ${detail.riskScore} · ${detail.urgency} · opened ${formatDate(detail.createdAt)}`}
      />

      <div className="stack-sm" style={{ marginBottom: 20 }}>
        <Alert tone="info" title="Why this is here">{detail.reason || 'No reason recorded.'}</Alert>
        {detail.accountHistory.flagged && <Alert tone="bad" title="This account is already flagged">Earlier reviews confirmed fraud.</Alert>}
        {!open && detail.note && <Alert tone="info" title={`Decision: ${detail.status}`}>{detail.note}</Alert>}
      </div>

      <div className="builder">
        <section className="card">
          <div className="card-head"><h2>Typed and read</h2></div>
          <div className="card-body stack">
            {detail.comparison.length === 0 ? (
              <p className="hint">The document was not read automatically, so there is nothing to compare. Open the file and check it by eye.</p>
            ) : (
              <table className="table compact">
                <thead><tr><th>Field</th><th>Entered</th><th>Document</th><th /></tr></thead>
                <tbody>
                  {detail.comparison.map((r) => (
                    <tr key={r.field}>
                      <td>{r.label}</td><td>{r.typed || '—'}</td><td>{r.read ?? 'not read'}</td>
                      <td>{r.status === 'match' ? 'Matches' : r.status === 'mismatch' ? <b>Differs</b> : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <dl className="kv">
              <dt>Patient</dt><dd>{detail.patient.fullName} · {detail.patient.mrNumber} · {detail.patient.bloodGroup} · born {detail.patient.birthYear}</dd>
              <dt>Doctor</dt><dd>{rx.doctorName} · PMDC {rx.pmdcNumber}</dd>
              <dt>Hospital</dt><dd>{hospital(rx.hospitalId)}</dd>
              <dt>Dated</dt><dd>{rx.issuedOn}</dd>
              <dt>Prescribed</dt><dd>{plural(rx.unitsPrescribed, 'unit')} of {rx.bloodGroup}</dd>
              <dt>File</dt><dd>{rx.fileName} · {fileSize(rx.fileSize)}</dd>
              <dt>Fingerprint</dt><dd className="mono">{rx.fileHash.slice(0, 16)}…{rx.pHash ? ` · look ${rx.pHash}` : ''}</dd>
              {rx.reading && (<><dt>Read by</dt><dd>{rx.reading.engine}, confidence {rx.reading.confidence}%</dd></>)}
            </dl>
            {detail.fileUrl && <div><a className="btn sm" href={detail.fileUrl} target="_blank" rel="noreferrer">Open the document</a></div>}
          </div>
        </section>

        <section className="card">
          <div className="card-head"><h2>Signals</h2></div>
          <div className="card-body stack">
            {detail.flags.length === 0 ? <p className="hint">No signals recorded.</p> : (
              <ul className="plain-list">
                {detail.flags.map((f, i) => (
                  <li key={`${f.code}-${i}`}><span>{f.message}</span><Badge tone={severityTone(f.severity)}>{f.weight ?? ''}</Badge></li>
                ))}
              </ul>
            )}
            <dl className="kv">
              <dt>This account</dt>
              <dd>{detail.accountHistory.requests} {detail.accountHistory.requests === 1 ? 'request' : 'requests'}, {detail.accountHistory.refused} refused after review</dd>
            </dl>
            {detail.reports.length > 0 && (
              <div>
                <h3 className="sub-h">Donor reports</h3>
                <ul className="plain-list">
                  {detail.reports.map((r, i) => (<li key={i}><span><b>{r.kind}.</b> {r.note}</span></li>))}
                </ul>
              </div>
            )}
          </div>
        </section>
      </div>

      {open && (
        <section className="card" style={{ marginTop: 20 }}>
          <div className="card-head"><h2>Decision</h2></div>
          <div className="card-body stack">
            <Field label="Note for the record" htmlFor="note" error={noteError ?? undefined} hint="Say what you checked, for example that you called the ward.">
              <TextInput id="note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant="primary" onClick={() => void decide('Clear')} loading={busy === 'Clear'}>Clear: let donors be asked</Button>
              <Button onClick={() => void decide('Refuse')} loading={busy === 'Refuse'}>Refuse this request</Button>
              <Button variant="danger" onClick={() => void decide('Fraud')} loading={busy === 'Fraud'}>Refuse and flag the account</Button>
            </div>
            <p className="hint">Flagging the account refuses its future requests until the project team lifts it. Use it only when fraud is confirmed.</p>
          </div>
        </section>
      )}
    </>
  );
}
