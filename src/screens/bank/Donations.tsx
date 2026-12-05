import { useState, type FormEvent } from 'react';
import { BLOOD_GROUPS, type BloodGroup } from '../../engine';
import { useApp } from '../../state/AppContext';
import { Button, Field, GroupChip, PageHeader, Select, TextInput } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { useToast } from '../../ui/Toast';
import { LoadState, useLoad } from '../admin/shared';

/** Records a donation at this bank. A donor code restarts that donor's 90-day rest; a walk-in only adds stock. */
export function Donations() {
  const { repo } = useApp();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => repo.bankDonations());
  const [code, setCode] = useState('');
  const [group, setGroup] = useState<BloodGroup>('O+');
  const [units, setUnits] = useState('1');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const state = LoadState({ error, data, reload });
  if (state) return <>{state}</>;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      await repo.bankRecordDonation({ donorCode: code, group, units: Number(units) });
      toast.success(code.trim() ? `Donation by ${code.trim().toUpperCase()} recorded.` : 'Walk-in donation recorded.');
      setCode('');
      await reload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not record the donation.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Donations" subtitle="Record each donation as it happens. It adds to stock and, for a registered donor, starts their rest period." />
      <section className="card" style={{ marginBottom: 24 }}>
        <div className="card-head"><h2>Record a donation</h2></div>
        <form className="card-body stack" onSubmit={(e) => void submit(e)} noValidate>
          <div className="grid-2">
            <Field label="Donor code" htmlFor="don-code" optional hint="From the donor's BloodGrid profile, like D-1042. Leave empty for a walk-in donor.">
              <TextInput id="don-code" value={code} maxLength={12} onChange={(e) => setCode(e.target.value)} />
            </Field>
            <Field label="Blood group" htmlFor="don-group">
              <Select id="don-group" value={group} onChange={(e) => setGroup(e.target.value as BloodGroup)}>
                {BLOOD_GROUPS.map((g) => <option key={g} value={g}>{g}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Units" htmlFor="don-units" error={formError ?? undefined}>
            <Select id="don-units" value={units} onChange={(e) => setUnits(e.target.value)}>
              <option value="1">1</option>
              <option value="2">2</option>
            </Select>
          </Field>
          <div className="modal-actions"><Button type="submit" variant="primary" loading={busy}>Record donation</Button></div>
        </form>
      </section>

      <section className="card">
        <div className="card-head"><h2>Recent donations</h2></div>
        {data && data.length === 0 ? (
          <EmptyState title="No donations recorded">Recorded donations appear here.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Date</th><th>Donor</th><th>Group</th><th>Units</th></tr></thead>
              <tbody>
                {data?.map((d) => (
                  <tr key={d.id}>
                    <td data-label="Date">{d.donatedOn}</td>
                    <td data-label="Donor">{d.donorCode ?? 'Walk-in'}</td>
                    <td data-label="Group"><GroupChip group={d.group} /></td>
                    <td data-label="Units">{d.units}</td>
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
