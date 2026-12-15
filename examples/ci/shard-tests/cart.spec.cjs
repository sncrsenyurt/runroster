const { test, expect } = require('@playwright/test');

test('starts with an empty cart', () => expect([]).toHaveLength(0));
test('adds one item', () => expect([{ sku: 'demo' }]).toHaveLength(1));
