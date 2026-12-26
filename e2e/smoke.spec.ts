import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const dataset = JSON.parse(readFileSync('public/data/funds.json', 'utf8')) as {
  funds: { schemeName: string }[];
};
const fundNames = new Set(dataset.funds.map((fund) => fund.schemeName));

// A signed-out visitor must need nothing but this origin, and a test run must
// not read from or write to the live Firebase project.
test.beforeEach(async ({ page }) => {
  await page.route(
    (url) => url.hostname !== 'localhost',
    (route) => route.abort(),
  );
});

test('public pages render from the static dataset', async ({ page }) => {
  const uncaught: string[] = [];
  page.on('pageerror', (error) => uncaught.push(error.message));
  const main = page.locator('main');

  await page.goto('/');
  const topFund = main.locator('h4').first();
  await expect(topFund).toBeVisible();
  expect(fundNames).toContain(await topFund.textContent());

  await page.goto('/explorer?category=Debt');
  const rows = main.locator('tbody tr');
  await expect(rows.first()).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/category=Debt/);
  await expect(rows.first()).toBeVisible();

  const fundLink = rows.first().getByRole('link');
  const fundName = (await fundLink.textContent())!;
  await fundLink.click();
  await expect(page).toHaveURL(/\/fund\//);
  await expect(main.getByRole('heading', { level: 1, name: fundName })).toBeVisible();

  await page.goto('/builder');
  await expect(main.getByText('Suggested split')).toBeVisible();

  await page.goto('/evaluate');
  await expect(main.getByRole('heading', { name: 'Evaluate Holdings' })).toBeVisible();

  expect(uncaught).toEqual([]);
});

const brokenDatasets = {
  'is missing': { status: 404, body: 'Not Found' },
  'is malformed': { status: 200, contentType: 'application/json', body: '{"funds": [' },
};

for (const [label, response] of Object.entries(brokenDatasets)) {
  test(`shows an error with a working retry when funds.json ${label}`, async ({ page }) => {
    await page.route('**/data/funds.json', (route) => route.fulfill(response));
    const error = page.getByRole('alert');

    for (const path of ['/explorer', '/builder', '/evaluate', '/']) {
      await page.goto(path);
      await expect(error).toContainText('Fund data could not be loaded');
    }

    await page.unroute('**/data/funds.json');
    await error.getByRole('button', { name: 'Reload' }).click();
    await expect(error).toBeHidden();
    await expect(page.locator('main h4').first()).toBeVisible();
  });
}

// A tab left open across a deploy: the old route chunk is gone and GitHub Pages
// answers with its HTML 404 page.
test('reloads once, then stops, when a route chunk is gone', async ({ page }) => {
  let loads = 0;
  page.on('load', () => loads++);
  await page.goto('/');
  await page.route('**/assets/FundExplorer-*.js', (route) =>
    route.fulfill({ status: 404, contentType: 'text/html', body: '<!doctype html>' }),
  );

  await page.getByRole('link', { name: 'Fund Explorer' }).click();
  await expect(page.getByRole('alert')).toContainText('newer version');
  await expect.poll(() => loads).toBe(2); // the first visit, plus one automatic reload
  await page.waitForTimeout(1000); // long enough for a reload loop to show itself
  expect(loads).toBe(2);
});
