import { useApp } from '../../state/AppContext';
import { Alert, PageHeader } from '../../ui/kit';
import { EmptyState } from '../../ui/States';
import { LoadState, useLoad } from '../admin/shared';

/** The other active banks, read only. Requests between banks come in the next release. */
export function Partners() {
  const { repo } = useApp();
  const { data, error, reload } = useLoad(() => repo.bankPartners());
  const state = LoadState({ error, data, reload });
  if (state) return <>{state}</>;
  return (
    <>
      <PageHeader title="Partner banks" subtitle="Other blood banks on BloodGrid." />
      <div style={{ marginBottom: 20 }}>
        <Alert tone="info" title="Requests between banks are not part of this release">
          Call a partner directly for now. Asking a partner for units through BloodGrid, and recommending which one to ask, comes later.
        </Alert>
      </div>
      <section className="card">
        {data && data.length === 0 ? (
          <EmptyState title="No other banks yet">An administrator adds banks to the registry.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Name</th><th>Kind</th><th>Sector</th></tr></thead>
              <tbody>
                {data?.map((b) => (
                  <tr key={b.id}>
                    <td data-label="Name"><div className="cell-title">{b.name}</div></td>
                    <td data-label="Kind">{b.kind}</td>
                    <td data-label="Sector">{b.sector}</td>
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
