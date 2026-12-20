const test = require('node:test');
const assert = require('node:assert/strict');
const prompts = require('../src/config/prompts/restaurantPrompts');

test('restaurant prompts are channel-neutral', () => {
  const orderPrompt = prompts.buildMenuPrompt([{ id: 'p1', name: 'Chicken Shawarma', price: 2500 }], 'hello');
  const qaPrompt = prompts.buildQAPrompt({ business_name: 'Test Kitchen', menu: [] }, 'hello');
  assert.match(orderPrompt, /customer message/i);
  assert.match(qaPrompt, /takes orders through chat/i);
  assert.doesNotMatch(orderPrompt, /WhatsApp/i);
  assert.doesNotMatch(qaPrompt, /WhatsApp/i);
});
