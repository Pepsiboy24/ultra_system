const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db/mock_db.json');

test('local Ngozi fixture has a synthetic Instagram identity and shawarma menu item', () => {
  const client = db.clients.find(row => row.id === 'cli-003');
  assert.ok(client);
  assert.equal(client.test_fixture_only, true);
  assert.equal(client.instagram_account_id, 'ig-test-account-ngozi');
  assert.equal(client.instagram_access_token, null);

  const item = db.products.find(row => row.client_id === client.id && row.name === 'Chicken Shawarma');
  assert.ok(item);
  assert.equal(item.test_fixture_only, true);
});
