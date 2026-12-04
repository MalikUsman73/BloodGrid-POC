import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { BLOOD_GROUPS, type BloodGroup } from '../../engine';
import { SECTORS, stockStatus } from '../../data';
import { useApp } from '../../state/AppContext';
import { Alert, Button, Field, GroupChip, PageHeader, Select, TextInput } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { useToast } from '../../ui/Toast';
import { LoadState, useLoad } from '../admin/shared';

/** A donor drive: ask available, eligible donors of one group to come in. Donors never see each other. */
export function Outreach() {
  const { repo } = useApp();
  const toast = useToast();
  const [params] = useSearchParams();
  const overview = useLoad(() => repo.bankOverview());
  const { data, error, reload } = useLoad(() => repo.bankCampaigns());
  const firstLow = overview.data?.stock.find((r) => stockStatus(r) !== 'OK')?.group;
  const initial = (BLOOD_GROUPS as readonly string[]).includes(params.get('group') ?? '') ? (params.get('group') as BloodGroup) : undefined;
  const [group, setGroup] = useState<BloodGroup | null>(initial ?? null);
  const chosen = group ?? firstLow ?? 'O+';
  const [sectors, setSectors] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [result, setResult] = useState<{ audience: number; eligible: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const state = LoadState({ error, data, reload });
  if (state) return <>{state}</>;

  const bankName = overview.data?.bank.name ?? 'Our blood bank';
  const suggestion = `${bankName} is running low on ${chosen} blood. If you can, please donate this week.`;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setResult(null);
    setBusy(true);
    try {
      const r = await repo.bankCreateCampaign({ group: chosen, sectors, message: message.trim() || suggestion });
      setResult(r);
      toast.success(`${r.audience} ${r.audience === 1 ? 'donor' : 'donors'} notified.`);
      setMessage('');
      await Promise.all([reload(), overview.reload()]);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not send the campaign.');
    } finally {
      setBusy(false);
    }
  }

  const toggleSector = (id: string) => setSectors((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <>
      <PageHeader title="Donor outreach" subtitle="Notify available donors of one blood group who are past their 90-day rest. Nobody is notified twice within 14 days." />

      <section className="card" style={{ marginBottom: 24 }}>
        <div className="card-head"><h2>New campaign</h2></div>
        <form className="card-body stack" onSubmit={(e) => void submit(e)} noValidate>
          <Field label="Blood group" htmlFor="cp-group" hint={firstLow ? `${firstLow} is low in your stock.` : undefined}>
            <Select id="cp-group" value={chosen} onChange={(e) => setGroup(e.target.value as BloodGroup)}>
              {BLOOD_GROUPS.map((g) => <option key={g} value={g}>{g}</option>)}
            </Select>
          </Field>
          <fieldset className="field" style={{ border: 0, padding: 0 }}>
            <legend className="label">Sectors <span className="opt">None chosen means every sector</span></legend>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {SECTORS.map((s) => (
                <label key={s.id} className="chip-check">
                  <input type="checkbox" checked={sectors.includes(s.id)} onChange={() => toggleSector(s.id)} /> {s.id}
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Message" htmlFor="cp-message" error={formError ?? undefined} hint="10 to 300 characters. Leave empty to send the suggested message.">
            <TextInput id="cp-message" value={message} maxLength={300} placeholder={suggestion} onChange={(e) => setMessage(e.target.value)} />
          </Field>
          {result && (
            <Alert tone={result.audience > 0 ? 'ok' : 'info'} title={`${result.audience} notified`}>
              {result.eligible} {result.eligible === 1 ? 'donor is' : 'donors are'} eligible in those sectors. Donors without an account, or asked in the last 14 days, are not notified.
            </Alert>
          )}
          <div className="modal-actions"><Button type="submit" variant="primary" loading={busy}>Send campaign</Button></div>
        </form>
      </section>

      <section className="card">
        <div className="card-head"><h2>Past campaigns</h2></div>
        {data && data.length === 0 ? (
          <EmptyState title="No campaigns yet">Campaigns you send are listed here.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Sent</th><th>Group</th><th>Sectors</th><th>Notified</th><th>Message</th></tr></thead>
              <tbody>
                {data?.map((c) => (
                  <tr key={c.id}>
                    <td data-label="Sent">{new Date(c.createdAt).toLocaleString()}</td>
                    <td data-label="Group"><GroupChip group={c.group} /></td>
                    <td data-label="Sectors">{c.sectors.length ? c.sectors.join(', ') : 'All'}</td>
                    <td data-label="Notified">{c.audience}</td>
                    <td data-label="Message">{c.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
