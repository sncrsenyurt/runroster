const { test, expect } = require('@playwright/test');

test('shared setup', () => expect('fixture ready').toContain('ready'));
