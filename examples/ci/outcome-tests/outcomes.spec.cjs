const { test, expect } = require('@playwright/test');
const scenario = process.env.RUNROSTER_DEMO_OUTCOME;

test('known failure behaves as expected', () => {
  test.fail();
  expect(scenario).toBe('unexpected-pass');
});

test('retry-sensitive check', ({}, info) => {
  expect(scenario !== 'unstable' || info.retry > 0).toBe(true);
});

test('optional path is actually exercised', () => {
  test.skip(scenario === 'unstable', 'demonstrate a green runner with an omitted test');
  expect(true).toBe(true);
});
