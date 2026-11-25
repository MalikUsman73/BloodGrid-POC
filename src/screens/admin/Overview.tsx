import { Link } from 'react-router-dom';
import { useApp } from '../../state/AppContext';
import { Alert, PageHeader, Stat } from '../../ui/kit';
import { IconActivity, IconBuilding, IconCheck, IconClock, IconShield, IconUsers } from '../../ui/icons';
import { LoadState, useLoad } from './shared';

/** The state of the whole system on one page, and where a person is needed. */
export function Overview() {
  const { repo } = useApp();
  const { data: o, error, reload } = useLoad(() => repo.adminOverview());
  const state = LoadState({ error, data: o, reload });
  if (state || !o) return <>{state}</>;

  return (
    <>
      <PageHeader title="Overview" subtitle="Accounts, donors and requests across BloodGrid." />

      {(o.review.open > 0 || o.users.flagged > 0 || o.reportsLast7Days > 0) && (
        <div className="stack-sm" style={{ marginBottom: 20 }}>
          {o.review.open > 0 && (
            <Alert tone="warn" title={`${o.review.open} review ${o.review.open === 1 ? 'case is' : 'cases are'} waiting`}>
              Donors are not asked about a held request until it is cleared. <Link to="/admin/safety">Open the review cases</Link>.
            </Alert>
          )}
          {o.reportsLast7Days > 0 && (
            <Alert tone="info" title={`${o.reportsLast7Days} donor ${o.reportsLast7Days === 1 ? 'report' : 'reports'} in the last 7 days`}>
              <Link to="/admin/safety?tab=reports">Read the reports</Link>.
            </Alert>
          )}
        </div>
      )}

      <h2 className="section-title">Requests</h2>
      <div className="stats" style={{ marginBottom: 24 }}>
        <Stat label="Waiting for donors" value={o.requests.awaiting} icon={<IconClock />} />
        <Stat label="Not filled" value={o.requests.unfilled} icon={<IconActivity />} detail="Need another round" />
        <Stat label="Confirmed" value={o.requests.confirmed} icon={<IconCheck />} />
        <Stat label="Held for review" value={o.requests.inReview} icon={<IconShield />} detail={`${o.requests.rejected} rejected`} />
        <Stat label="Last 7 days" value={o.requests.last7Days} detail={`${o.requests.total} requests in all`} />
      </div>

      <h2 className="section-title">People</h2>
      <div className="stats" style={{ marginBottom: 24 }}>
        <Stat label="Accounts" value={o.users.total} icon={<IconUsers />} detail={`${o.users.donor} donors · ${o.users.recipient} recipients`} />
        <Stat label="Staff" value={o.users.admin + o.users.reviewer + o.users.bloodBank} detail={`${o.users.admin} admins · ${o.users.reviewer} reviewers · ${o.users.bloodBank} banks`} />
        <Stat label="Flagged" value={o.users.flagged} detail="After a confirmed fraud review" />
        <Stat label="Suspended" value={o.users.suspended} />
      </div>

      <h2 className="section-title">Donor pool and blood banks</h2>
      <div className="stats">
        <Stat label="Donors in the pool" value={o.donors.total} icon={<IconUsers />} />
        <Stat label="Available" value={o.donors.available} detail={`${o.donors.total - o.donors.available} switched off`} />
        <Stat label="Held by a request" value={o.donors.held} />
        <Stat label="Blood banks" value={o.banks.active} icon={<IconBuilding />} detail={`${o.banks.total - o.banks.active} switched off`} />
      </div>
    </>
  );
}
