import { HashRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { homeFor } from './auth/roles';
import type { Role } from './auth/types';
import { Home as DonorHome } from './screens/donor/Home';
import { History as DonorHistory } from './screens/donor/History';
import { Profile as DonorProfile } from './screens/donor/Profile';
import { Audit as AdminAudit } from './screens/admin/Audit';
import { Banks as AdminBanks } from './screens/admin/Banks';
import { Donors as AdminDonors } from './screens/admin/Donors';
import { Overview as AdminOverview } from './screens/admin/Overview';
import { Requests as AdminRequests } from './screens/admin/Requests';
import { Safety as AdminSafety } from './screens/admin/Safety';
import { Users as AdminUsers } from './screens/admin/Users';
import { Case as ReviewCaseScreen } from './screens/reviewer/Case';
import { Queue as ReviewQueue } from './screens/reviewer/Queue';
import { Donations as BankDonations } from './screens/bank/Donations';
import { Outreach as BankOutreach } from './screens/bank/Outreach';
import { Partners as BankPartners } from './screens/bank/Partners';
import { Stock as BankStock } from './screens/bank/Stock';
import { Account } from './screens/Account';
import { Inbox } from './screens/Inbox';
import { Privacy, Terms } from './screens/public/Legal';
import { ForgotPassword } from './screens/public/ForgotPassword';
import { ResetPassword } from './screens/public/ResetPassword';
import { Conversation, Conversations } from './screens/Messages';
import { Landing } from './screens/public/Landing';
import { Login } from './screens/public/Login';
import { Signup } from './screens/public/Signup';
import { Dashboard } from './screens/recipient/Dashboard';
import { HowItWorks } from './screens/recipient/HowItWorks';
import { NewRequest } from './screens/recipient/NewRequest';
import { Patients } from './screens/recipient/Patients';
import { RequestDetail } from './screens/recipient/RequestDetail';
import { Requests } from './screens/recipient/Requests';
import { AppProvider, useApp } from './state/AppContext';
import { SessionProvider, useSession } from './state/Session';
import { AppShell, type NavItem } from './ui/AppShell';
import { IconActivity, IconBook, IconBuilding, IconHeart, IconHome, IconInbox, IconList, IconPlus, IconShield, IconUser, IconUsers } from './ui/icons';
import { ToastProvider } from './ui/Toast';

const BANK_NAV: NavItem[] = [
  { to: '/bank', label: 'Stock', icon: IconBuilding, end: true },
  { to: '/bank/donations', label: 'Donations', icon: IconHeart },
  { to: '/bank/outreach', label: 'Outreach', icon: IconInbox },
  { to: '/bank/partners', label: 'Partners', icon: IconUsers },
  { to: '/bank/inbox', label: 'Notifications', icon: IconActivity },
  { to: '/bank/account', label: 'Account', icon: IconUser },
];

const DONOR_NAV: NavItem[] = [
  { to: '/donor', label: 'Home', icon: IconHome, end: true },
  { to: '/donor/messages', label: 'Messages', icon: IconUsers },
  { to: '/donor/inbox', label: 'Notifications', icon: IconInbox },
  { to: '/donor/history', label: 'History', icon: IconList },
  { to: '/donor/profile', label: 'Profile', icon: IconUser },
  { to: '/donor/account', label: 'Account', icon: IconShield },
];

const RECIPIENT_NAV: NavItem[] = [
  { to: '/recipient', label: 'Overview', icon: IconHome, end: true },
  { to: '/recipient/new', label: 'New request', icon: IconPlus },
  { to: '/recipient/requests', label: 'Requests', icon: IconList },
  { to: '/recipient/messages', label: 'Messages', icon: IconUsers },
  { to: '/recipient/inbox', label: 'Notifications', icon: IconInbox },
  { to: '/recipient/patients', label: 'Patients', icon: IconUsers },
  { to: '/recipient/how-it-works', label: 'How it works', icon: IconBook },
  { to: '/recipient/account', label: 'Account', icon: IconUser },
];

const REVIEWER_NAV: NavItem[] = [{ to: '/reviewer', label: 'Review queue', icon: IconList, end: true }];

const ADMIN_NAV: NavItem[] = [
  { to: '/admin', label: 'Overview', icon: IconHome, end: true },
  { to: '/admin/users', label: 'Users', icon: IconUsers },
  { to: '/admin/requests', label: 'Requests', icon: IconList },
  { to: '/admin/donors', label: 'Donors', icon: IconHeart },
  { to: '/admin/banks', label: 'Banks', icon: IconBuilding },
  { to: '/admin/safety', label: 'Safety', icon: IconShield },
  { to: '/admin/audit', label: 'Audit', icon: IconActivity },
];

/** Keeps each area to the role that owns it. The database enforces the same rule; this only routes. */
function RequireRole({ role }: { role: Role }) {
  const { ready } = useApp();
  const { profile, loading } = useSession();
  if (!ready || loading) {
    return <div className="state" style={{ minHeight: '100vh', alignContent: 'center' }} aria-busy="true">Loading…</div>;
  }
  if (!profile) return <Navigate to={`/login?role=${role}`} replace />;
  if (profile.role !== role) return <Navigate to={homeFor(profile.role)} replace />;
  return <Outlet />;
}

export default function App() {
  return (
    <AppProvider>
      <SessionProvider>
        <ToastProvider>
          <HashRouter>
            <Routes>
              <Route index element={<Landing />} />
              <Route path="login" element={<Login />} />
              <Route path="signup" element={<Signup />} />
              <Route path="privacy" element={<Privacy />} />
              <Route path="terms" element={<Terms />} />
              <Route path="forgot-password" element={<ForgotPassword />} />
              <Route path="reset-password" element={<ResetPassword />} />

              <Route element={<RequireRole role="donor" />}>
                <Route path="donor" element={<AppShell items={DONOR_NAV} roleLabel="Donor" inboxTo="/donor/inbox" />}>
                  <Route index element={<DonorHome />} />
                  <Route path="history" element={<DonorHistory />} />
                  <Route path="inbox" element={<Inbox />} />
                  <Route path="messages" element={<Conversations base="/donor" />} />
                  <Route path="messages/:id" element={<Conversation base="/donor" />} />
                  <Route path="profile" element={<DonorProfile />} />
                  <Route path="account" element={<Account />} />
                </Route>
              </Route>

              <Route element={<RequireRole role="recipient" />}>
                <Route path="recipient" element={<AppShell items={RECIPIENT_NAV} roleLabel="Recipient" inboxTo="/recipient/inbox" />}>
                  <Route index element={<Dashboard />} />
                  <Route path="new" element={<NewRequest />} />
                  <Route path="requests" element={<Requests />} />
                  <Route path="requests/:id" element={<RequestDetail />} />
                  <Route path="patients" element={<Patients />} />
                  <Route path="inbox" element={<Inbox />} />
                  <Route path="messages" element={<Conversations base="/recipient" />} />
                  <Route path="messages/:id" element={<Conversation base="/recipient" />} />
                  <Route path="how-it-works" element={<HowItWorks />} />
                  <Route path="account" element={<Account />} />
                </Route>
              </Route>

              <Route element={<RequireRole role="blood_bank" />}>
                <Route path="bank" element={<AppShell items={BANK_NAV} roleLabel="Blood bank" inboxTo="/bank/inbox" />}>
                  <Route index element={<BankStock />} />
                  <Route path="donations" element={<BankDonations />} />
                  <Route path="outreach" element={<BankOutreach />} />
                  <Route path="partners" element={<BankPartners />} />
                  <Route path="inbox" element={<Inbox />} />
                  <Route path="account" element={<Account />} />
                </Route>
              </Route>

              <Route element={<RequireRole role="reviewer" />}>
                <Route path="reviewer" element={<AppShell items={REVIEWER_NAV} roleLabel="Reviewer" />}>
                  <Route index element={<ReviewQueue />} />
                  <Route path="cases/:id" element={<ReviewCaseScreen />} />
                </Route>
              </Route>

              <Route element={<RequireRole role="admin" />}>
                <Route path="admin" element={<AppShell items={ADMIN_NAV} roleLabel="Admin" />}>
                  <Route index element={<AdminOverview />} />
                  <Route path="users" element={<AdminUsers />} />
                  <Route path="requests" element={<AdminRequests />} />
                  <Route path="donors" element={<AdminDonors />} />
                  <Route path="banks" element={<AdminBanks />} />
                  <Route path="safety" element={<AdminSafety />} />
                  <Route path="safety/cases/:id" element={<ReviewCaseScreen base="/admin/safety" backLabel="Safety" />} />
                  <Route path="audit" element={<AdminAudit />} />
                </Route>
              </Route>

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </HashRouter>
        </ToastProvider>
      </SessionProvider>
    </AppProvider>
  );
}
