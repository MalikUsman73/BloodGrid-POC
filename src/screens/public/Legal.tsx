import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Brand } from '../../ui/AppShell';

function Page({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <div className="site">
      <header className="site-nav">
        <div className="site-nav-inner">
          <Brand />
          <div className="site-actions"><Link className="btn ghost" to="/">Back to home</Link></div>
        </div>
      </header>
      <main className="wrap" style={{ maxWidth: 760, paddingTop: 40, paddingBottom: 64 }}>
        <h1>{title}</h1>
        <p className="cell-sub">Last updated {updated}</p>
        {children}
      </main>
    </div>
  );
}

/** What BloodGrid keeps about people, why, who sees it, and how to get it back or have it removed. */
export function Privacy() {
  return (
    <Page title="Privacy policy" updated="4 December 2026">
      <p>BloodGrid helps people who need blood reach donors nearby. This page says what we keep, why, and what you can do about it.</p>

      <h2>What we keep</h2>
      <ul>
        <li><strong>Everyone:</strong> your name, email address and role. Passwords are never stored by us; they are handled by the sign-in service.</li>
        <li><strong>Donors:</strong> blood group, sector, whether you are available, and your last donation date. We do not collect a street address or an exact position.</li>
        <li><strong>People raising a request:</strong> the patient's name, hospital record number, blood group and year of birth, and the prescription file you upload.</li>
        <li><strong>Messages</strong> between a donor and a person who accepted each other, and notifications we send you.</li>
      </ul>

      <h2>Who sees what</h2>
      <ul>
        <li>A person raising a request sees a donor <strong>code, blood group and sector</strong>. They never see a donor's name, phone number or address.</li>
        <li>Only after a donor accepts can the two of them message each other, and only by first name.</li>
        <li>Prescription files are private. Only the person who uploaded one, and reviewers and administrators checking a request, can open it.</li>
        <li>Blood bank staff see their own bank's stock, donations and campaigns, and nothing about individual patients.</li>
      </ul>

      <h2>Why we keep it</h2>
      <p>To check a request is genuine, find compatible donors close by, let them answer, and protect donors from being contacted too often. We do not sell data and we do not show advertising.</p>

      <h2>Your choices</h2>
      <ul>
        <li><strong>Download your data</strong> from the Account page, as one file.</li>
        <li><strong>Close your account</strong> from the Account page. Open requests are cancelled, a donor leaves the pool, your messages and notifications are deleted, and patient names are removed.</li>
        <li><strong>Switch off</strong> as a donor at any time from your home page. You will not be asked until you switch back on.</li>
      </ul>

      <h2>Pilot notice</h2>
      <p>BloodGrid is a final-year project. It must not be used for real medical emergencies. In an emergency, go to the nearest hospital or blood bank.</p>
      <p>Questions or removal requests that you cannot do yourself: contact the project owner through your university.</p>
    </Page>
  );
}

/** The rules for using BloodGrid. */
export function Terms() {
  return (
    <Page title="Terms of use" updated="4 December 2026">
      <p>By creating an account you agree to these terms.</p>

      <h2>What BloodGrid is</h2>
      <p>BloodGrid is a matching service. It does not collect, test, store or give out blood, and it does not give medical advice. Hospitals and blood banks make every medical decision.</p>

      <h2>If you raise a request</h2>
      <ul>
        <li>Only raise a request for a real patient, with a real prescription from a registered doctor.</li>
        <li>Do not upload a document that is false, altered or copied from someone else. Requests that look false are held or refused, and the account can be flagged or suspended.</li>
        <li>Never ask a donor for payment. Selling blood is not allowed through BloodGrid.</li>
      </ul>

      <h2>If you donate</h2>
      <ul>
        <li>You must be at least 18 and in good health, and you must wait at least 90 days between donations.</li>
        <li>Answer honestly about your availability and last donation. Donating is always your choice, and you can decline any request.</li>
      </ul>

      <h2>For everyone</h2>
      <ul>
        <li>Keep your sign-in details private and do not share your account.</li>
        <li>Do not try to find out who a donor is, send spam or abuse, or look at other people's data.</li>
        <li>An administrator may suspend an account that breaks these terms. The reason is written to an action log.</li>
      </ul>

      <h2>Limits</h2>
      <p>This is a pilot with no promise that a donor will be found or will arrive in time. Do not rely on it in an emergency.</p>
      <p>Read the <Link to="/privacy">privacy policy</Link> to see how we handle your information.</p>
    </Page>
  );
}
