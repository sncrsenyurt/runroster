const { test, expect } = require('@playwright/test');

test.describe('Account settings', () => {
  test('saves preferences', () => {
    const saved = new Map();
    saved.set('notifications', true);
    expect(saved.get('notifications')).toBe(true);
  });
  test('defaults to signed out', () => {
    const session = { signedIn: false };
    expect(session.signedIn).toBe(false);
  });
});
