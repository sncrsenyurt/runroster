module.exports = {
  testDir: './shard-tests',
  workers: 1,
  projects: [
    { name: 'setup', testMatch: /shared\.setup\.cjs$/ },
    { name: 'app', testMatch: /\.spec\.cjs$/, dependencies: ['setup'] }
  ]
};
