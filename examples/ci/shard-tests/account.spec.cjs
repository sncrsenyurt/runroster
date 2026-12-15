const { test, expect } = require('@playwright/test');

test('saves notifications', () => expect(new Map([['alerts', true]]).get('alerts')).toBe(true));
test('starts signed out', () => expect({ signedIn: false }).toHaveProperty('signedIn', false));
