const assert = require('node:assert/strict');

/** A fresh review profile must opt out before setup, since restart flushes queued usage.
 * During loading the control is unchecked and disabled. Unchecking it then is a no-op. */
module.exports = async function declineReviewUsage(page, product = require('../brand/identity.json').name) {
  const label = { name: 'Help improve ' + product + ' by sharing usage', exact: true };
  await page.getByRole('checkbox', { ...label, checked: true, disabled: false }).waitFor();
  const [response] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === '/api/settings/usage-sharing' && item.request().method() === 'PUT'),
    page.getByRole('checkbox', label).uncheck(),
  ]);
  assert.ok(response.ok(), 'Usage sharing withdrawal failed');
  assert.equal((await response.json()).enabled, false, 'Usage sharing withdrawal was not saved');
  await page.getByRole('checkbox', { ...label, checked: false, disabled: false }).waitFor();
};
