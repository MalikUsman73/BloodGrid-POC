import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'bloodgrid1';

async function signInAdmin(page: Page) {
  await page.goto('/#/login?role=admin');
  await page.getByLabel('Email').fill('admin@bloodgrid.demo');
  await page.getByLabel('Password', { exact: true }).fill('AdminDemo1!');
  await page.getByRole('button', { name: 'Sign in as admin' }).click();
  await expect(page).toHaveURL(/#\/admin/);
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

test('only an administrator reaches the admin portal', async ({ page }) => {
  await page.goto('/#/admin');
  await expect(page).toHaveURL(/#\/login/);

  await page.goto('/#/signup?role=recipient');
  await page.getByLabel('Full name').fill('Test Recipient');
  await page.getByLabel('Email').fill('nobody@example.com');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel(/I understand this is a pilot/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/#\/recipient/);
  await page.goto('/#/admin/users');
  await expect(page).toHaveURL(/#\/recipient/);
});

test('an administrator manages users, banks and the audit log', async ({ page }) => {
  // A recipient to manage.
  await page.goto('/#/signup?role=recipient');
  await page.getByLabel('Full name').fill('Managed Recipient');
  await page.getByLabel('Email').fill('managed@example.com');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel(/I understand this is a pilot/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/#\/recipient/);
  await page.getByRole('button', { name: 'Sign out' }).first().click();

  await signInAdmin(page);
  for (const [name, heading] of [['Users', 'Users'], ['Requests', 'Requests'], ['Donors', 'Donors'], ['Banks', 'Blood banks'], ['Safety', 'Safety'], ['Audit', 'Audit log']]) {
    await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name }).click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }

  // Suspend the recipient, with a note, and see it in the audit log.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Users' }).click();
  const row = page.getByRole('row', { name: /Managed Recipient/ });
  await row.getByRole('button', { name: 'Suspend' }).click();
  await page.getByRole('button', { name: 'Suspend account' }).click();
  await expect(page.getByText('Write a note of 5 to 300 characters').first()).toBeVisible();
  await page.getByLabel('Note for the action log').fill('Pending a fraud inquiry');
  await page.getByRole('button', { name: 'Suspend account' }).click();
  await expect(row.getByText('Suspended')).toBeVisible();

  // Add a blood bank.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Banks' }).click();
  await page.getByRole('button', { name: 'Add blood bank' }).click();
  await page.getByLabel('Name').fill('Lakeside Blood Bank');
  await page.getByRole('button', { name: 'Add blood bank' }).last().click();
  await expect(page.getByText('Lakeside Blood Bank')).toBeVisible();

  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Audit' }).click();
  await expect(page.getByText('Pending a fraud inquiry')).toBeVisible();
  await expect(page.getByText('Add bank')).toBeVisible();

  // The suspended account cannot sign in.
  await page.getByRole('button', { name: 'Sign out' }).first().click();
  await page.goto('/#/login?role=recipient');
  await page.getByLabel('Email').fill('managed@example.com');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in as recipient' }).click();
  await expect(page.getByText('This account has been suspended')).toBeVisible();
});
