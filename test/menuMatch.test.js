const test = require('node:test');
const assert = require('node:assert/strict');
const menuMatch = require('../src/utils/menuMatch');

const menu = [
  { id: 'shawarma-chicken', name: 'Chicken Shawarma', is_available: true },
  { id: 'shawarma-beef', name: 'Beef Shawarma', is_available: true },
  { id: 'jollof', name: 'Jollof Rice', is_available: true }
];

function matchedId(message) {
  const result = menuMatch.rescue({ items: [] }, message, menu);
  return result.items.find(item => item.outcome === 'matched')?.product_id;
}

test('rescues greetings, ordering typos and chicken shawarma', () => {
  assert.equal(matchedId("hi i'd like to ordeer Chicken Shawarma"), 'shawarma-chicken');
  assert.equal(matchedId('hello, can I get chiken shwarma'), 'shawarma-chicken');
});

test('strips common Nigerian-English ordering phrasing and asks about generic shawarma', () => {
  const result = menuMatch.rescue(
    { items: [] },
    'Hello pls I will like to order shawarma',
    [
      { id: 'chicken', name: 'Chicken Shawarma', is_available: true },
      { id: 'beef', name: 'Beef Shawarma', is_available: true },
      { id: 'sausage', name: 'Sausage Shawarma', is_available: true },
      { id: 'double', name: 'Double Chicken Shawarma', is_available: true },
      { id: 'coke', name: 'Coke', is_available: true }
    ]
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].outcome, 'ambiguous');
  assert.ok(result.items[0].candidates.includes('chicken'));
  assert.ok(result.items[0].candidates.includes('beef'));
});

test('extracts quantities and word quantities', () => {
  const two = menuMatch.rescue({ items: [] }, '2 chicken shawarma', menu).items[0];
  const word = menuMatch.rescue({ items: [] }, 'two jollof rice', menu).items[0];
  assert.equal(two.product_id, 'shawarma-chicken');
  assert.equal(two.quantity, 2);
  assert.equal(word.product_id, 'jollof');
  assert.equal(word.quantity, 2);
});

test('does not guess when a term is ambiguous', () => {
  assert.equal(menuMatch.matchTerm('shawarma', menu).outcome, 'ambiguous');
});

test('provides ranked diagnostic scores', () => {
  const result = menuMatch.diagnose('chiken shwarma', menu);
  assert.equal(result[0].candidates[0].product_id, 'shawarma-chicken');
  assert.ok(result[0].candidates[0].score > 0.7);
});

test('does not convert a question into an order', () => {
  const result = menuMatch.rescue({ items: [] }, 'How much is chicken shawarma?', menu);
  assert.equal(result.items.length, 0);
});
