import { expect, test } from '@playwright/test';

const PASSWORD = 'secret123';

test('a donor changes their password, downloads their data, and closes the account', async ({ page }) => {
  await page.goto('/#/signup?role=donor');
  await page.getByLabel('Full name').fill('Closing Donor');
  await page.getByLabel('Email').fill('closing@example.com');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'O+', exact: true }).click();
  await page.getByLabel('Your sector').selectOption({ index: 1 });
  await page.getByLabel(/I am at least 18/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/#\/donor/);

  await page.getByRole('link', { name: 'Account' }).first().click();
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible();

  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download my data' }).click()]);
  expect(file.suggestedFilename()).toBe('bloodgrid-my-data.json');

  await page.getByLabel('New password', { exact: true }).fill('newsecret456');
  await page.getByLabel('Repeat the new password').fill('different789');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByText('The two passwords do not match.')).toBeVisible();
  await page.getByLabel('Repeat the new password').fill('newsecret456');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByText('Password changed.')).toBeVisible();

  const close = page.getByRole('button', { name: 'Close my account' });
  await expect(close).toBeDisabled();
  await page.getByLabel('Type CLOSE to confirm').fill('CLOSE');
  await close.click();
  await expect(page).toHaveURL(/#\/(login|$)/);

  await page.goto('/#/login?role=donor');
  await page.getByLabel('Email').fill('closing@example.com');
  await page.getByLabel('Password', { exact: true }).fill('newsecret456');
  await page.getByRole('button', { name: /Sign in as donor/ }).click();
  await expect(page.getByText('Could not sign in')).toBeVisible();
});

test('the privacy policy and terms are public and linked from sign-up', async ({ page }) => {
  await page.goto('/#/privacy');
  await expect(page.getByRole('heading', { name: 'Privacy policy' })).toBeVisible();
  await page.goto('/#/terms');
  await expect(page.getByRole('heading', { name: 'Terms of use' })).toBeVisible();
  await page.goto('/#/signup?role=donor');
  await expect(page.getByRole('link', { name: 'privacy policy' })).toBeVisible();
});
