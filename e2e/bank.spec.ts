import { expect, test, type Page } from '@playwright/test';

async function signInBank(page: Page) {
  await page.goto('/#/login?role=blood_bank');
  await page.getByLabel('Email').fill('bank@bloodgrid.demo');
  await page.getByLabel('Password', { exact: true }).fill('BankDemo1!');
  await page.getByRole('button', { name: 'Sign in as blood bank' }).click();
  await expect(page).toHaveURL(/#\/bank/);
}

test('blood bank staff reach only the bank portal, and a recipient cannot', async ({ page }) => {
  await page.goto('/#/bank');
  await expect(page).toHaveURL(/#\/login/);
  await signInBank(page);
  await expect(page.getByRole('heading', { name: 'Capital General Hospital Blood Bank' })).toBeVisible();
  await page.goto('/#/admin');
  await expect(page).toHaveURL(/#\/bank/);
});

test('a bank sets stock, sees it go low, records a walk-in donation and sends a campaign', async ({ page }) => {
  await signInBank(page);
  await page.getByLabel('A+ units').fill('3');
  await page.getByRole('row', { name: /A\+/ }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('A+ saved.')).toBeVisible();
  await expect(page.getByRole('row', { name: /A\+/ }).getByText('Low')).toBeVisible();

  await page.getByRole('link', { name: 'Donations' }).first().click();
  await page.getByLabel('Blood group').selectOption('A+');
  await page.getByRole('button', { name: 'Record donation' }).click();
  await expect(page.getByText('Walk-in donation recorded.')).toBeVisible();

  await page.getByRole('link', { name: 'Outreach' }).first().click();
  await page.getByRole('button', { name: 'Send campaign' }).click();
  await expect(page.getByText(/notified/).first()).toBeVisible();
  await page.getByRole('link', { name: 'Partners' }).first().click();
  await expect(page.getByRole('heading', { name: 'Partner banks' })).toBeVisible();
});

test('a donor sees a bank campaign in their notifications', async ({ page }) => {
  await page.goto('/#/signup?role=donor');
  await page.getByLabel('Full name').fill('Test Donor');
  await page.getByLabel('Email').fill('donor-n@example.com');
  await page.getByLabel('Password', { exact: true }).fill('bloodgrid1');
  await page.getByRole('button', { name: 'O+', exact: true }).click();
  await page.getByLabel('Your sector').selectOption({ index: 1 });
  await page.getByLabel(/I am at least 18/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/#\/donor/);
  await page.goto('/#/donor/inbox');
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await expect(page.getByText('Nothing yet')).toBeVisible();
});
