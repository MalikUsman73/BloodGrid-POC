import type { Flag, PatientInput } from '../workflow';
import type { BloodBank } from '../workflow';
import type { BloodGroup, MatchOutcome } from '../engine';
import {
  DonorUnavailableError,
  RequestRefusedError,
  RequestRejectedError,
  type AdminAction,
  type AdminBank,
  type AdminDonor,
  type AdminMatchAudit,
  type AdminOverview,
  type AdminReport,
  type AdminRequest,
  type AdminUser,
  type AppNotification,
  type BankDonation,
  type BankOverview,
  type BankStaff,
  type Campaign,
  type CampaignResult,
  type ChatMessage,
  type ConversationSummary,
  type StockLogRow,
  type BankInput,
  type DonorOffer,
  type DonorProfile,
  type NewRequestInput,
  type Patient,
  type Pool,
  type Report,
  type ReportKind,
  type Repository,
  type RequestDetail,
  type RequestRow,
  type RequestStatus,
  type ReviewCase,
  type ReviewDetail,
  type ReviewOutcome,
  type RoundInput,
  type StaffRole,
  type SubmitResult,
} from './types';

interface ApiErrorBody {
  error?: { code?: string; message?: string; flags?: Flag[]; fields?: Record<string, string> };
}

/**
 * The Repository over the BloodGrid API. Identity stays with Supabase Auth: the browser signs in there
 * and sends its token with every call, and the API acts as that user. Rules live on the server and in
 * the database, so this file only moves data and turns the API's errors back into the same error types
 * the screens already handle.
 */
export class HttpRepository implements Repository {
  readonly source = 'supabase' as const;

  constructor(
    private readonly baseUrl: string,
    private readonly getToken: () => Promise<string | null>,
    private readonly fetcher: typeof fetch = (...args) => fetch(...args),
  ) {}

  private async call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, form?: FormData): Promise<T> {
    const token = await this.getToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await this.fetcher(`${this.baseUrl}/v1${path}`, { method, headers, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
    } catch {
      throw new Error('Could not reach the BloodGrid server. Check your connection.');
    }
    if (res.ok) return (await res.json()) as T;
    let parsed: ApiErrorBody = {};
    try {
      parsed = (await res.json()) as ApiErrorBody;
    } catch {
      /* not JSON: fall through to a generic message */
    }
    const e = parsed.error;
    if (e?.code === 'donor_unavailable') throw new DonorUnavailableError();
    if (e?.code === 'refused') throw new RequestRefusedError(e.flags ?? []);
    if (e?.code === 'rejected') throw new RequestRejectedError(e.fields ?? {});
    throw new Error(e?.message ?? `The server answered ${res.status}.`);
  }

  private get = <T>(path: string) => this.call<T>('GET', path);
  private post = <T = void>(path: string, body: unknown = {}) => this.call<T>('POST', path, body);

  getPool(sector: string): Promise<Pool> {
    return this.get(`/pool?sector=${encodeURIComponent(sector)}`);
  }
  listPatients(): Promise<Patient[]> {
    return this.get('/patients');
  }
  savePatient(input: PatientInput): Promise<Patient> {
    return this.post('/patients', input);
  }
  submitRequest(input: NewRequestInput): Promise<SubmitResult> {
    const { file, ...meta } = input;
    const form = new FormData();
    form.set('meta', JSON.stringify(meta));
    if (file) form.set('file', file, input.prescription.document?.name ?? 'prescription');
    return this.call('POST', '/requests', undefined, form);
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  recordRound(_input: RoundInput): Promise<RequestStatus> {
    return Promise.reject(new Error('Donors are chosen by the server. Use runMatching.'));
  }
  runMatching(requestId: string): Promise<{ status: RequestStatus; outcome: MatchOutcome }> {
    return this.post(`/requests/${encodeURIComponent(requestId)}/match`);
  }
  listRequests(): Promise<RequestRow[]> {
    return this.get('/requests');
  }
  async getRequest(id: string): Promise<RequestDetail | null> {
    try {
      return await this.get<RequestDetail>(`/requests/${encodeURIComponent(id)}`);
    } catch (e) {
      if (e instanceof Error && /not found/i.test(e.message)) return null;
      throw e;
    }
  }
  async cancelRequest(id: string): Promise<void> {
    await this.post(`/requests/${encodeURIComponent(id)}/cancel`);
  }
  async appealRequest(id: string, note: string): Promise<void> {
    await this.post(`/requests/${encodeURIComponent(id)}/appeal`, { note });
  }
  respond(requestDonorId: string, state: 'Accepted' | 'Declined'): Promise<RequestStatus> {
    return this.post(`/offers/${encodeURIComponent(requestDonorId)}/respond`, { state });
  }
  async confirmDonation(requestDonorId: string, outcome: 'Donated' | 'No show', thanks?: string): Promise<void> {
    await this.post(`/offers/${encodeURIComponent(requestDonorId)}/confirm`, { outcome, thanks });
  }
  async reset(): Promise<void> {
    await this.post('/reset');
  }

  donorProfile(): Promise<DonorProfile | null> {
    return this.get('/donor/profile');
  }
  donorOffers(): Promise<DonorOffer[]> {
    return this.get('/donor/offers');
  }
  async setAvailability(available: boolean): Promise<void> {
    await this.call('PUT', '/donor/availability', { available });
  }

  async reportRequest(input: { requestId: string; kind: ReportKind; note: string }): Promise<void> {
    await this.post('/reports', input);
  }
  myReports(): Promise<Report[]> {
    return this.get('/reports/mine');
  }
  async prescriptionUrl(requestId: string): Promise<string | null> {
    return (await this.get<{ url: string | null }>(`/requests/${encodeURIComponent(requestId)}/prescription-url`)).url;
  }

  listReviewCases(): Promise<ReviewCase[]> {
    return this.get('/review/cases');
  }
  getReviewCase(id: string): Promise<ReviewDetail | null> {
    return this.get(`/review/cases/${encodeURIComponent(id)}`);
  }
  async decideReview(id: string, outcome: ReviewOutcome, note: string): Promise<void> {
    await this.post(`/review/cases/${encodeURIComponent(id)}/decision`, { outcome, note });
  }

  listBanks(): Promise<BloodBank[]> {
    return this.get('/banks');
  }

  adminOverview(): Promise<AdminOverview> {
    return this.get('/admin/overview');
  }
  adminUsers(): Promise<AdminUser[]> {
    return this.get('/admin/users');
  }
  async adminSetRole(userId: string, role: StaffRole, note: string): Promise<void> {
    await this.post(`/admin/users/${encodeURIComponent(userId)}/role`, { role, note });
  }
  async adminSetFlagged(userId: string, flagged: boolean, note: string): Promise<void> {
    await this.post(`/admin/users/${encodeURIComponent(userId)}/flag`, { flagged, note });
  }
  async adminSetSuspended(userId: string, suspended: boolean, note: string): Promise<void> {
    await this.post(`/admin/users/${encodeURIComponent(userId)}/suspend`, { suspended, note });
  }
  adminRequests(): Promise<AdminRequest[]> {
    return this.get('/admin/requests');
  }
  async adminCancelRequest(id: string, note: string): Promise<void> {
    await this.post(`/admin/requests/${encodeURIComponent(id)}/cancel`, { note });
  }
  adminDonors(): Promise<AdminDonor[]> {
    return this.get('/admin/donors');
  }
  async adminSetDonorAvailable(id: string, available: boolean, note: string): Promise<void> {
    await this.call('PUT', `/admin/donors/${encodeURIComponent(id)}/availability`, { available, note });
  }
  adminReports(): Promise<AdminReport[]> {
    return this.get('/admin/reports');
  }
  adminMatchAudit(): Promise<AdminMatchAudit[]> {
    return this.get('/admin/match-audit');
  }
  adminActions(): Promise<AdminAction[]> {
    return this.get('/admin/actions');
  }
  adminBanks(): Promise<AdminBank[]> {
    return this.get('/admin/banks');
  }
  async adminSaveBank(input: BankInput): Promise<string> {
    return (await this.call<{ id: string }>('PUT', '/admin/banks', input)).id;
  }
  adminBankStaff(): Promise<BankStaff[]> {
    return this.get('/admin/bank-staff');
  }
  async adminSetBankStaff(userId: string, bankId: string, note: string) {
    await this.post(`/admin/users/${encodeURIComponent(userId)}/bank`, { bankId, note });
  }

  bankOverview(): Promise<BankOverview> {
    return this.get('/bank/overview');
  }
  bankStockHistory(group?: BloodGroup): Promise<StockLogRow[]> {
    return this.get(`/bank/stock-history${group ? `?group=${encodeURIComponent(group)}` : ''}`);
  }
  async bankSetStock(group: BloodGroup, units: number, reason = '') {
    await this.call('PUT', `/bank/stock/${encodeURIComponent(group)}`, { units, reason });
  }
  async bankSetThreshold(group: BloodGroup, threshold: number) {
    await this.call('PUT', `/bank/threshold/${encodeURIComponent(group)}`, { threshold });
  }
  async bankRecordDonation(input: { donorCode: string; group: BloodGroup; units: number }) {
    await this.post('/bank/donations', input);
  }
  bankDonations(): Promise<BankDonation[]> {
    return this.get('/bank/donations');
  }
  bankCampaigns(): Promise<Campaign[]> {
    return this.get('/bank/campaigns');
  }
  bankCreateCampaign(input: { group: BloodGroup; sectors: string[]; message: string }): Promise<CampaignResult> {
    return this.post('/bank/campaigns', input);
  }
  bankPartners(): Promise<BloodBank[]> {
    return this.get('/bank/partners');
  }

  myConversations(): Promise<ConversationSummary[]> {
    return this.get('/conversations');
  }
  listMessages(requestDonorId: string): Promise<ChatMessage[]> {
    return this.get(`/conversations/${encodeURIComponent(requestDonorId)}/messages`);
  }
  async sendMessage(requestDonorId: string, body: string) {
    await this.post(`/conversations/${encodeURIComponent(requestDonorId)}/messages`, { body });
  }

  exportMyData(): Promise<Record<string, unknown>> {
    return this.get('/account/export');
  }
  async closeMyAccount() {
    await this.post('/account/close', { confirm: 'CLOSE' });
  }

  myNotifications(): Promise<AppNotification[]> {
    return this.get('/notifications');
  }
  async markNotificationsRead(id?: string) {
    await this.post('/notifications/read', { id: id ?? null });
  }
}

