import { expect, test } from '@playwright/test';

test('a donor who types another role\'s address is sent back to their own area', async ({ page }) => {
  await page.goto('/#/signup?role=donor');
  await page.getByLabel('Full name').fill('Plain Donor');
  await page.getByLabel('Email').fill('plain@example.com');
  await page.getByLabel('Password', { exact: true }).fill('secret123');
  await page.getByRole('button', { name: 'O+', exact: true }).click();
  await page.getByLabel('Your sector').selectOption({ index: 1 });
  await page.getByLabel(/I am at least 18/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/#\/donor/);
  for (const path of ['/#/admin', '/#/admin/users', '/#/reviewer', '/#/bank', '/#/recipient/new']) {
    await page.goto(path);
    await expect(page).toHaveURL(/#\/donor/);
  }
});

test('script in a name is shown as text and never runs', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss(); });
  const name = '<img src=x onerror="alert(1)"> <script>alert(2)</script>';
  await page.goto('/#/signup?role=donor');
  await page.getByLabel('Full name').fill(name);
  await page.getByLabel('Email').fill('xss@example.com');
  await page.getByLabel('Password', { exact: true }).fill('secret123');
  await page.getByRole('button', { name: 'O+', exact: true }).click();
  await page.getByLabel('Your sector').selectOption({ index: 1 });
  await page.getByLabel(/I am at least 18/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/#\/donor/);
  await page.getByRole('link', { name: 'Account' }).first().click();
  await expect(page.getByText('<img src=x', { exact: false }).first()).toBeVisible();
  expect(await page.locator('img[src="x"]').count()).toBe(0);
  expect(dialogs).toEqual([]);
});

test('a signed-out visitor cannot open any workspace address', async ({ page }) => {
  for (const path of ['/#/donor', '/#/recipient', '/#/bank', '/#/admin', '/#/reviewer', '/#/donor/account']) {
    await page.goto(path);
    await expect(page).toHaveURL(/#\/login/);
  }
});
