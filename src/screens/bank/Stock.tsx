import { useState } from 'react';
import { Link } from 'react-router-dom';
import { stockStatus, type BankStockRow } from '../../data';
import { useApp } from '../../state/AppContext';
import { Alert, Badge, Button, GroupChip, PageHeader, Stat, TextInput } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { useToast } from '../../ui/Toast';
import { IconActivity, IconHeart, IconInbox } from '../../ui/icons';
import { LoadState, useLoad } from '../admin/shared';

const TONE = { OK: 'ok', Low: 'warn', Empty: 'bad' } as const;

/** The bank's own stock: counts typed in by staff, a low-stock threshold per group, and the history of every change. */
export function Stock() {
  const { repo } = useApp();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => repo.bankOverview());
  const history = useLoad(() => repo.bankStockHistory());
  const [units, setUnits] = useState<Record<string, string>>({});
  const [thresholds, setThresholds] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const state = LoadState({ error, data, reload });
  if (state || !data) return <>{state}</>;

  async function save(row: BankStockRow) {
    const u = units[row.group] ?? String(row.units);
    const t = thresholds[row.group] ?? String(row.lowThreshold);
    setBusy(row.group);
    try {
      if (Number(u) !== row.units) await repo.bankSetStock(row.group, Number(u), 'Stock count');
      if (Number(t) !== row.lowThreshold) await repo.bankSetThreshold(row.group, Number(t));
      toast.success(`${row.group} saved.`);
      setUnits((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== row.group)));
      setThresholds((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== row.group)));
      await Promise.all([reload(), history.reload()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(null);
    }
  }

  const low = data.stock.filter((r) => stockStatus(r) !== 'OK');
  const total = data.stock.reduce((n, r) => n + r.units, 0);

  return (
    <>
      <PageHeader
        title={data.bank.name}
        subtitle={`${data.bank.kind} · sector ${data.bank.sector}. Stock is the count your staff enter; BloodGrid does not forecast it.`}
      />

      {low.length > 0 && (
        <div style={{ marginBottom: 20 }}>
          <Alert tone="warn" title={`${low.length} ${low.length === 1 ? 'group is' : 'groups are'} low or empty`}>
            {low.map((r) => r.group).join(', ')}. <Link to="/bank/outreach">Ask donors to come in</Link>.
          </Alert>
        </div>
      )}

      <div className="stats" style={{ marginBottom: 24 }}>
        <Stat label="Units in stock" value={total} icon={<IconHeart />} />
        <Stat label="Low or empty" value={low.length} icon={<IconActivity />} detail="Against your thresholds" />
        <Stat label="Donated, last 30 days" value={data.donations30d} detail="Units recorded here" />
        <Stat label="Campaigns, last 30 days" value={data.campaigns30d} icon={<IconInbox />} />
      </div>

      <section className="card" style={{ marginBottom: 24 }}>
        <div className="card-head"><h2>Stock by blood group</h2></div>
        <div className="table-wrap">
          <table className="cards">
            <thead><tr><th>Group</th><th>Status</th><th>Units</th><th>Low at or below</th><th>Last updated</th><th /></tr></thead>
            <tbody>
              {data.stock.map((r) => {
                const status = stockStatus(r);
                const u = units[r.group] ?? String(r.units);
                const t = thresholds[r.group] ?? String(r.lowThreshold);
                const dirty = u !== String(r.units) || t !== String(r.lowThreshold);
                return (
                  <tr key={r.group}>
                    <td data-label="Group"><GroupChip group={r.group} /></td>
                    <td data-label="Status"><Badge tone={TONE[status]}>{status === 'OK' ? 'In stock' : status}</Badge></td>
                    <td data-label="Units">
                      <TextInput inputMode="numeric" aria-label={`${r.group} units`} style={{ width: 90 }} value={u}
                        onChange={(e) => setUnits({ ...units, [r.group]: e.target.value.replace(/\D/g, '') })} />
                    </td>
                    <td data-label="Low at or below">
                      <TextInput inputMode="numeric" aria-label={`${r.group} low threshold`} style={{ width: 90 }} value={t}
                        onChange={(e) => setThresholds({ ...thresholds, [r.group]: e.target.value.replace(/\D/g, '') })} />
                    </td>
                    <td data-label="Last updated">{r.updatedAt ? new Date(r.updatedAt).toLocaleString() : 'Never'}</td>
                    <td><Button size="sm" variant="primary" disabled={!dirty || u === '' || t === ''} loading={busy === r.group} onClick={() => void save(r)}>Save</Button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="card-head"><h2>Recent changes</h2></div>
        {history.data && history.data.length === 0 ? (
          <EmptyState title="No changes yet">Every stock change and recorded donation is listed here.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>When</th><th>Group</th><th>Change</th><th>Now</th><th>Reason</th></tr></thead>
              <tbody>
                {history.data?.map((l) => (
                  <tr key={l.id}>
                    <td data-label="When">{new Date(l.createdAt).toLocaleString()}</td>
                    <td data-label="Group"><GroupChip group={l.group} /></td>
                    <td data-label="Change">{l.delta > 0 ? `+${l.delta}` : l.delta}</td>
                    <td data-label="Now">{l.unitsAfter}</td>
                    <td data-label="Reason">{l.reason}</td>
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
