import pg from 'pg';

export function label(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value) && !value.startsWith('-');
}

export function connection() {
  const raw = process.env.RUNROSTER_DATABASE_URL;
  if (!raw) throw new Error('RUNROSTER_DATABASE_URL is required');
  let url;
  try { url = new URL(raw); } catch { throw new Error('Invalid database URL'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.pathname.slice(1)) {
    throw new Error('Expected a PostgreSQL connection URL');
  }
  // Local disposable PostgreSQL is supported without TLS. Remote hosts must
  // use verified TLS; do not permit query options that override SSL settings.
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const modes = url.searchParams.getAll('sslmode');
  const allowed = new Set(['sslmode', 'channel_binding']);
  if ([...url.searchParams.keys()].some(key => !allowed.has(key)) ||
      modes.length > 1 || url.searchParams.getAll('channel_binding').length > 1 ||
      (!local && modes[0] !== 'verify-full') ||
      (local && modes.length && !['disable', 'verify-full'].includes(modes[0])) ||
      (url.searchParams.has('channel_binding') && url.searchParams.get('channel_binding') !== 'require')) {
    throw new Error('Use sslmode=verify-full for remote PostgreSQL (optional channel_binding=require)');
  }
  try {
    const client = new pg.Client({
      connectionString: raw,
      enableChannelBinding: url.searchParams.get('channel_binding') === 'require',
      connectionTimeoutMillis: 10000,
      query_timeout: 15000,
      statement_timeout: 12000
    });
    // Keep asynchronous connection failures from printing driver diagnostics.
    client.on('error', () => {});
    return client;
  } catch {
    throw new Error('Invalid database connection settings');
  }
}

