#!/usr/bin/env node
import { createServer } from 'node:http';
import { connection, label } from './database.mjs';
import { analytics } from './analytics.mjs';

const e = value => String(value ?? '—').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rate = (n, d) => d ? (100 * n / d).toFixed(1) + '%' : '—';
const table = (headers, rows) => '<div class="scroll"><table><thead><tr>' +
  headers.map(h => '<th scope="col">' + e(h) + '</th>').join('') +
  '</tr></thead><tbody>' + (rows.length ? rows.map(row =>
    '<tr>' + row.map(cell => '<td>' + e(cell) + '</td>').join('') + '</tr>').join('') :
    '<tr><td colspan="' + headers.length + '">No data yet</td></tr>') + '</tbody></table></div>';

function render(d) {
  const cards = [
    ['Audited runs', d.runs], ['Clean runs', rate(d.cleanRuns, d.runs)],
    ['Clean planned observations', rate(d.cleanObservations, d.observations)],
    ['Unexpected failures', d.failingObservations], ['Flaky observations', d.flakyObservations]
  ];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>RunRoster QA Analytics</title><style>
  :root{color-scheme:light;font:15px system-ui,sans-serif;color:#17233b;background:#f5f7fb}body{max-width:1250px;margin:0 auto;padding:24px}header{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}h1{font-size:28px;margin:0}h2{margin-top:24px;font-size:19px}p{color:#526077;line-height:1.5}a{color:#164b9b}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(164px,1fr));gap:12px}.card,.scroll{border:1px solid #d9e1ed;background:#fff;border-radius:10px;padding:14px}.card b{display:block;font-size:25px;margin-top:8px}.scroll{overflow:auto;padding:0}table{border-collapse:collapse;width:100%;min-width:560px}th,td{text-align:left;padding:11px;border-bottom:1px solid #e7ecf3;vertical-align:top}th{background:#eef2f8;font-size:13px}td{overflow-wrap:anywhere}tr:last-child td{border:0}.notice{background:#fff5d7;padding:10px;border-radius:8px}.trend{display:grid;gap:8px}.day{display:grid;grid-template-columns:110px 1fr 100px;gap:12px;align-items:center}.bar{width:100%;height:12px;accent-color:#237b65}small{color:#526077}@media(max-width:500px){body{padding:14px}.day{grid-template-columns:95px 1fr 70px}}
  </style></head><body><header><h1>RunRoster QA Analytics</h1><a href="/">Refresh</a></header>
  <p>Stream: <strong>${e(d.stream)}</strong> · latest 100 recorded audits</p>
  <div class="cards">${cards.map(([name,value])=>'<div class="card">'+e(name)+'<b>'+e(value)+'</b></div>').join('')}</div>
  ${d.legacyRuns ? '<p class="notice">'+e(d.legacyRuns)+' older runs have aggregate counts only; excluded from test-level rates.</p>' : ''}
  <p>Clean means the planned test ran with an expected outcome. Missing, skipped, incomplete, flaky and unexpected failures count against clean rate. Unplanned tests and runner errors still affect run-level status. Rates describe recorded observations, not all historical CI or a causal diagnosis.</p>
  <h2>Daily clean test trend (UTC)</h2><div class="trend">${d.days.map(day=>`<div class="day"><span>${e(day.day)}</span><progress class="bar" max="${e(day.planned || 1)}" value="${e(day.passed)}" aria-label="Daily clean planned tests"></progress><span>${e(rate(day.passed, day.planned))}</span></div>`).join('') || '<p>No runs recorded.</p>'}</div>
  <h2>Weekly trend (UTC, week starting Monday)</h2>
  ${table(['Week','Runs','Clean runs','Clean planned tests'],d.weeks.map(w=>[w.week,w.runs,rate(w.clean,w.runs),rate(w.passed,w.planned)]))}
  <h2>Most problematic tests</h2><p>Top 100 by non-clean observations. First and last issue commits in this window are observed associations, not proof of causation.</p>
  ${table(['Project / file / test','Planned','Clean','Failed','Flaky','Missing','Skipped','Incomplete','First issue commit','Last issue commit'],d.tests.map(t=>[ [t.project||'default',t.file,t.titlePath.join(' › ')].join(' / '),t.planned,rate(t.clean,t.planned),t.failing,t.flaky,t.missing,t.skipped,t.incomplete,t.firstIssueCommit,t.lastIssueCommit]))}
  <h2>Files with issues</h2>${table(['File','Planned','Issues','Failed','Flaky'],d.files.map(f=>[f.file,f.planned,f.issues,f.failing,f.flaky]))}
  <h2>Recent runs</h2>${table(['Recorded (UTC)','Run','Commit','Audit','Clean / planned','Runner errors'],d.recentRuns.map(r=>[r.recordedAt,r.runId,r.commit,r.ok?'PASS':'FAIL',r.counts.passed+' / '+r.planned,r.runnerErrors]))}
  </body></html>`;
}

const [stream, portText = '8787', ...extra] = process.argv.slice(2);
if (!label(stream) || !/^\d{1,5}$/.test(portText) || Number(portText) > 65535 || extra.length) {
  console.error('Usage: node examples/history/dashboard.mjs <stream> [port]');
  process.exitCode = 2;
} else {
  let server;
  try {
    // Validate the DB configuration and schema before advertising readiness.
    const probe = connection();
    try { await probe.connect(); await analytics(probe, stream); }
    finally { await probe.end(); }
    const port = Number(portText);
    let active = false;
    server = createServer(async (req, res) => {
      const bound = server.address().port;
      const headers = { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'", 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (req.headers.host !== '127.0.0.1:' + bound || req.method !== 'GET' || req.url !== '/') {
        res.writeHead(404, headers).end('Not found'); return;
      }
      if (active) { res.writeHead(503, headers).end('Refresh in a moment'); return; }
      active = true;
      let client;
      try {
        client = connection();
        await client.connect();
        const data = await analytics(client, stream);
        res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' }).end(render(data));
      } catch {
        res.writeHead(503, headers).end('Cannot read history. Check your database connection and schema.');
      } finally {
        if (client) await client.end().catch(()=>{});
        active = false;
      }
    });
    server.on('error', () => { console.error('Dashboard could not listen on the requested port'); process.exitCode = 2; });
    server.listen(port, '127.0.0.1', () => console.log('Dashboard: http://127.0.0.1:' + server.address().port + '/'));
  } catch {
    console.error('Dashboard startup failed; check the database URL and run history init');
    process.exitCode = 2;
  }
}
