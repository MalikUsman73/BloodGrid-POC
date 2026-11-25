import { useState, type FormEvent } from 'react';
import { SECTORS, type AdminBank } from '../../data';
import { useApp } from '../../state/AppContext';
import type { BankKind } from '../../workflow';
import { Badge, Button, Field, PageHeader, Select, TextInput } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { useToast } from '../../ui/Toast';
import { LoadState, useLoad } from './shared';

const KINDS: BankKind[] = ['Government', 'Non-profit', 'Hospital'];
interface Draft { id?: string; name: string; sector: string; kind: BankKind; active: boolean }
const blank: Draft = { name: '', sector: SECTORS[0].id, kind: 'Non-profit', active: true };

/** Registered blood banks. Seekers are shown the active ones nearest the hospital on a critical request. */
export function Banks() {
  const { repo } = useApp();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => repo.adminBanks());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const state = LoadState({ error, data, reload });
  if (state) return <>{state}</>;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setBusy(true);
    setFormError(null);
    try {
      await repo.adminSaveBank(draft);
      toast.success(draft.id ? 'Blood bank updated.' : 'Blood bank added.');
      setDraft(null);
      await reload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save the blood bank.');
    } finally {
      setBusy(false);
    }
  }

  async function toggle(b: AdminBank) {
    try {
      await repo.adminSaveBank({ id: b.id, name: b.name, sector: b.sector, kind: b.kind, active: !b.active });
      toast.success(b.active ? `${b.name} switched off.` : `${b.name} switched on.`);
      await reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update the blood bank.');
    }
  }

  return (
    <>
      <PageHeader
        title="Blood banks"
        subtitle="BloodGrid does not reserve stock or message a bank. Seekers see the nearest active ones on a critical request and call them."
        actions={<Button variant="primary" onClick={() => { setFormError(null); setDraft({ ...blank }); }}>Add blood bank</Button>}
      />

      {draft && (
        <section className="card" style={{ marginBottom: 20 }}>
          <div className="card-head"><h2>{draft.id ? 'Edit blood bank' : 'Add a blood bank'}</h2></div>
          <form className="card-body stack" onSubmit={(e) => void save(e)} noValidate>
            <Field label="Name" htmlFor="bank-name" error={formError ?? undefined}>
              <TextInput id="bank-name" value={draft.name} maxLength={80} autoFocus onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <div className="grid-2">
              <Field label="Sector" htmlFor="bank-sector">
                <Select id="bank-sector" value={draft.sector} onChange={(e) => setDraft({ ...draft, sector: e.target.value })}>
                  {SECTORS.map((s) => <option key={s.id} value={s.id}>{s.id}</option>)}
                </Select>
              </Field>
              <Field label="Kind" htmlFor="bank-kind">
                <Select id="bank-kind" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as BankKind })}>
                  {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                </Select>
              </Field>
            </div>
            <div className="modal-actions">
              <Button onClick={() => setDraft(null)} disabled={busy}>Cancel</Button>
              <Button type="submit" variant="primary" loading={busy}>{draft.id ? 'Save changes' : 'Add blood bank'}</Button>
            </div>
          </form>
        </section>
      )}

      <section className="card">
        {data && data.length === 0 ? (
          <EmptyState title="No blood banks">Add one so seekers have somewhere to call on a critical request.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Name</th><th>Kind</th><th>Sector</th><th>Status</th><th /></tr></thead>
              <tbody>
                {data?.map((b) => (
                  <tr key={b.id}>
                    <td data-label="Name"><div className="cell-title">{b.name}</div><div className="cell-sub">{b.id}</div></td>
                    <td data-label="Kind">{b.kind}</td>
                    <td data-label="Sector">{b.sector}</td>
                    <td data-label="Status">{b.active ? <Badge tone="ok">Shown to seekers</Badge> : <Badge>Switched off</Badge>}</td>
                    <td>
                      <div className="row-actions">
                        <Button size="sm" onClick={() => { setFormError(null); setDraft({ id: b.id, name: b.name, sector: b.sector, kind: b.kind, active: b.active }); }}>Edit</Button>
                        <Button size="sm" onClick={() => void toggle(b)}>{b.active ? 'Switch off' : 'Switch on'}</Button>
                      </div>
                    </td>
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
