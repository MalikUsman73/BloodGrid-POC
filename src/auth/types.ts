import type { BloodGroup } from '../engine';

export type Role = 'donor' | 'recipient' | 'blood_bank' | 'reviewer' | 'admin';
/** Blood banks, reviewers and admins are set up by the project, never by sign-up. */
export type SignUpRole = Exclude<Role, 'blood_bank' | 'reviewer' | 'admin'>;

export interface Profile {
  id: string;
  email: string;
  role: Role;
  fullName: string;
}

export interface SignUpInput {
  role: SignUpRole;
  email: string;
  password: string;
  fullName: string;
  donor?: { bloodGroup: BloodGroup; sector: string; lastDonation?: string };
}

export type SignUpResult =
  | { status: 'signed-in'; profile: Profile }
  | { status: 'confirm-email'; email: string };

export type AuthErrorCode =
  | 'invalid-credentials'
  | 'email-taken'
  | 'weak-password'
  | 'invalid-details'
  | 'email-not-confirmed'
  | 'rate-limited'
  | 'suspended'
  | 'network'
  | 'wrong-role'
  | 'unknown';

export class AuthError extends Error {
  constructor(readonly code: AuthErrorCode, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface AuthService {
  readonly mode: 'supabase' | 'local';
  /** The signed-in person's profile, or null when signed out. */
  current(): Promise<Profile | null>;
  signUp(input: SignUpInput): Promise<SignUpResult>;
  signIn(email: string, password: string): Promise<Profile>;
  signOut(): Promise<void>;
  /** Sends a reset link. Always resolves the same way, so it never says whether an address has an account. */
  requestPasswordReset(email: string): Promise<void>;
  /** Sets a new password for the signed-in person, including someone who arrived from a reset link. */
  changePassword(newPassword: string): Promise<void>;
  /** Called whenever the session changes. Returns an unsubscribe function. */
  onChange(listener: (profile: Profile | null) => void): () => void;
}
