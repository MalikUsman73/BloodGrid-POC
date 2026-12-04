import { useMemo, useState } from 'react';
import { ROLE_LABEL } from '../../auth/roles';
import type { Role } from '../../auth/types';
import type { AdminUser, StaffRole } from '../../data';
import { useApp } from '../../state/AppContext';
import { useSession } from '../../state/Session';
import { Badge, Button, Field, PageHeader, Select } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { useToast } from '../../ui/Toast';
import { LoadState, matches, NoteDialog, useLoad } from './shared';

const STAFF_ROLES: StaffRole[] = ['recipient', 'blood_bank', 'reviewer', 'admin'];
const roleTone = (r: Role) => (r === 'admin' ? 'brand' : r === 'reviewer' || r === 'blood_bank' ? 'info' : 'neutral');

type Action =
  | { kind: 'role'; user: AdminUser }
  | { kind: 'bank'; user: AdminUser }
  | { kind: 'flag'; user: AdminUser }
  | { kind: 'suspend'; user: AdminUser };

/** Everyone with an account, and the few things an administrator can do to one. */
export function Users() {
  const { repo } = useApp();
  const { profile } = useSession();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => repo.adminUsers());
  const [query, setQuery] = useState('');
  const [role, setRole] = useState<'all' | Role>('all');
  const [action, setAction] = useState<Action | null>(null);
  const [newRole, setNewRole] = useState<StaffRole>('reviewer');
  const banks = useLoad(() => repo.adminBanks());
  const staff = useLoad(() => repo.adminBankStaff());
  const [bankId, setBankId] = useState('');

  const rows = useMemo(
    () => (data ?? []).filter((u) => (role === 'all' || u.role === role) && matches(query, u.fullName, u.email, u.donorCode)),
    [data, query, role],
  );
  const state = LoadState({ error, data, reload });
  if (state) return <>{state}</>;

  const done = async (message: string) => {
    setAction(null);
    toast.success(message);
    await reload();
  };

  return (
    <>
      <PageHeader title="Users" subtitle="Staff roles are given here, never at sign-up. Donor accounts keep their role." />
      <section className="card">
        <div className="toolbar">
          <input className="input grow" type="search" placeholder="Search name, email or donor code" aria-label="Search users" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Select aria-label="Filter by role" value={role} onChange={(e) => setRole(e.target.value as 'all' | Role)}>
            <option value="all">All roles</option>
            {(['donor', 'recipient', 'blood_bank', 'reviewer', 'admin'] as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </Select>
        </div>
        {rows.length === 0 ? (
          <EmptyState title="No one matches">Try a different search or role.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Person</th><th>Role</th><th>Status</th><th className="r">Requests</th><th>Joined</th><th /></tr></thead>
              <tbody>
                {rows.map((u) => {
                  const self = u.id === profile?.id;
                  return (
                    <tr key={u.id}>
                      <td data-label="Person"><div className="cell-title">{u.fullName}{self && ' (you)'}</div><div className="cell-sub">{u.email}{u.donorCode ? ` · ${u.donorCode}` : ''}</div></td>
                      <td data-label="Role"><Badge tone={roleTone(u.role)}>{ROLE_LABEL[u.role]}</Badge></td>
                      <td data-label="Status">
                        {!u.flagged && !u.suspended ? <span className="cell-sub">Active</span> : (
                          <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                            {u.flagged && <Badge tone="bad">Flagged</Badge>}
                            {u.suspended && <Badge tone="warn">Suspended</Badge>}
                          </span>
                        )}
                      </td>
                      <td className="r num" data-label="Requests">{u.requests}</td>
                      <td data-label="Joined">{new Date(u.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                      <td>
                        {!self && (
                          <div className="row-actions">
                            {u.role !== 'donor' && u.role !== 'admin' && <Button size="sm" onClick={() => { setBankId(staff.data?.find((x) => x.userId === u.id)?.bankId ?? banks.data?.[0]?.id ?? ''); setAction({ kind: 'bank', user: u }); }}>{u.role === 'blood_bank' ? 'Change bank' : 'Make bank staff'}</Button>}
                            {u.role !== 'donor' && <Button size="sm" onClick={() => { setNewRole(STAFF_ROLES.find((r) => r !== u.role && r !== 'blood_bank') ?? 'reviewer'); setAction({ kind: 'role', user: u }); }}>Change role</Button>}
                            <Button size="sm" onClick={() => setAction({ kind: 'flag', user: u })}>{u.flagged ? 'Remove flag' : 'Flag'}</Button>
                            {u.role !== 'admin' && <Button size="sm" variant={u.suspended ? 'secondary' : 'danger'} onClick={() => setAction({ kind: 'suspend', user: u })}>{u.suspended ? 'Restore' : 'Suspend'}</Button>}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {action?.kind === 'role' && (
        <NoteDialog
          title={`Change role for ${action.user.fullName}`} confirmLabel="Change role" onClose={() => setAction(null)}
          description="The account keeps its history. A reviewer or administrator can work the review queue; only an administrator reaches this portal."
          onConfirm={async (note) => { await repo.adminSetRole(action.user.id, newRole, note); await done(`${action.user.fullName} is now ${ROLE_LABEL[newRole].toLowerCase()}.`); }}
        >
          <Field label="New role" htmlFor="new-role">
            <Select id="new-role" value={newRole} onChange={(e) => setNewRole(e.target.value as StaffRole)}>
              {STAFF_ROLES.filter((r) => r !== action.user.role && r !== 'blood_bank').map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>
          </Field>
        </NoteDialog>
      )}
      {action?.kind === 'bank' && (
        <NoteDialog
          title={`${action.user.role === 'blood_bank' ? 'Change the bank for' : 'Make bank staff:'} ${action.user.fullName}`} confirmLabel="Save" onClose={() => setAction(null)}
          description="Bank staff see and change only their own bank's stock, donations and campaigns."
          onConfirm={async (note) => { await repo.adminSetBankStaff(action.user.id, bankId, note); await staff.reload(); await done(`${action.user.fullName} is staff of the chosen bank.`); }}
        >
          <Field label="Blood bank" htmlFor="staff-bank">
            <Select id="staff-bank" value={bankId} onChange={(e) => setBankId(e.target.value)}>
              {banks.data?.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.sector})</option>)}
            </Select>
          </Field>
        </NoteDialog>
      )}
      {action?.kind === 'flag' && (
        <NoteDialog
          title={action.user.flagged ? `Remove the flag from ${action.user.fullName}` : `Flag ${action.user.fullName}`} confirmLabel={action.user.flagged ? 'Remove flag' : 'Flag account'}
          danger={!action.user.flagged} onClose={() => setAction(null)}
          description={action.user.flagged ? 'Their later requests will no longer score as coming from a flagged account.' : 'Every later request from this account is checked as high risk and held for review.'}
          onConfirm={async (note) => { await repo.adminSetFlagged(action.user.id, !action.user.flagged, note); await done(action.user.flagged ? 'Flag removed.' : 'Account flagged.'); }}
        />
      )}
      {action?.kind === 'suspend' && (
        <NoteDialog
          title={action.user.suspended ? `Restore ${action.user.fullName}` : `Suspend ${action.user.fullName}`} confirmLabel={action.user.suspended ? 'Restore account' : 'Suspend account'}
          danger={!action.user.suspended} onClose={() => setAction(null)}
          description={action.user.suspended
            ? 'They can sign in again. A donor switches themselves back on in the pool.'
            : 'They are signed out and cannot sign in. Their open requests are closed and a donor leaves the pool.'}
          onConfirm={async (note) => { await repo.adminSetSuspended(action.user.id, !action.user.suspended, note); await done(action.user.suspended ? 'Account restored.' : 'Account suspended.'); }}
        />
      )}
    </>
  );
}
