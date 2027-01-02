#!/usr/bin/env node
import { createServer } from 'node:http';
import { connection, label } from './database.mjs';
import { analytics, runDetails, testDetails } from './analytics.mjs';

const e = value => String(value ?? '—').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// pg returns Date objects for direct rows and offset strings for JSON rows.
// Format both as the same UTC instant, independent of either session time zone.
const utc = value => new Date(value).toISOString();
const rate = (n, d) => d ? (100 * n / d).toFixed(1) + '%' : '—';
const runUrl = (id, page = 1) => '/run?' + new URLSearchParams({ run: id, page: String(page) });
const testUrl = id => '/test?' + new URLSearchParams({ test: id });
const link = (href, text) => '<a href="' + e(href) + '">' + e(text) + '</a>';
const table = (headers, rows, hrefForCell = () => null, empty = 'No data yet') => '<div class="scroll"><table><thead><tr>' +
  headers.map(h => '<th scope="col">' + e(h) + '</th>').join('') +
  '</tr></thead><tbody>' + (rows.length ? rows.map((row, rowIndex) =>
    '<tr>' + row.map((cell, i) => {
      const href = hrefForCell(row, i, rowIndex);
      return '<td>' + (href ? link(href, cell) : e(cell)) + '</td>';
    }).join('') + '</tr>').join('') :
    '<tr><td colspan="' + headers.length + '">' + e(empty) + '</td></tr>') + '</tbody></table></div>';

function layout(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${e(title)}</title><style>
  :root{color-scheme:light;font:15px system-ui,sans-serif;color:#17233b;background:#f5f7fb}body{max-width:1250px;margin:0 auto;padding:24px}header{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}h1{font-size:28px;margin:0}h2{margin-top:24px;font-size:19px}p{color:#526077;line-height:1.5}a{color:#164b9b}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(164px,1fr));gap:12px}.card,.scroll{border:1px solid #d9e1ed;background:#fff;border-radius:10px;padding:14px}.card b{display:block;font-size:25px;margin-top:8px}.scroll{overflow:auto;padding:0}table{border-collapse:collapse;width:100%;min-width:560px}th,td{text-align:left;padding:11px;border-bottom:1px solid #e7ecf3;vertical-align:top}th{background:#eef2f8;font-size:13px}td{overflow-wrap:anywhere}tr:last-child td{border:0}.notice{background:#fff5d7;padding:10px;border-radius:8px}.trend{display:grid;gap:8px}.day{display:grid;grid-template-columns:110px 1fr 100px;gap:12px;align-items:center}.bar{width:100%;height:12px;accent-color:#237b65}small{color:#526077}@media(max-width:500px){body{padding:14px}.day{grid-template-columns:95px 1fr 70px}}
  </style></head><body>${body}</body></html>`;
}

function render(d, includeClean) {
  const testEmpty = !d.observations ? 'No test-level observations yet' : 'No test issues in this window';
  const fileEmpty = !d.observations ? 'No test-level observations yet' : 'No file issues in this window';
  const cards = [
    ['Audited runs', d.runs], ['Clean runs', rate(d.cleanRuns, d.runs)],
    ['Clean planned observations', rate(d.cleanObservations, d.observations)],
    ['Unexpected failures', d.failingObservations], ['Flaky observations', d.flakyObservations],
    ['Missing observations', d.missingObservations], ['Skipped observations', d.skippedObservations],
    ['Incomplete observations', d.incompleteObservations]
  ];
  return layout('RunRoster QA Analytics', `<header><h1>RunRoster QA Analytics</h1><a href="${includeClean ? '/?view=all' : '/'}">Refresh</a></header>
  <p>Stream: <strong>${e(d.stream)}</strong> · latest 100 recorded audits</p>
  <div class="cards">${cards.map(([name,value])=>'<div class="card">'+e(name)+'<b>'+e(value)+'</b></div>').join('')}</div>
  ${d.legacyRuns ? '<p class="notice">'+e(d.legacyRuns)+' older runs have aggregate counts only; included in run counts and run rates, excluded from test-level rates and test trends.</p>' : ''}
  <p>Clean means the planned test ran with an expected outcome. Missing, skipped, incomplete, flaky and unexpected failures count against clean rate. Unplanned tests and runner errors still affect run-level status. Rates describe recorded observations, not all historical CI or a causal diagnosis.</p>
  <h2>Daily clean test trend (UTC)</h2><div class="trend">${d.days.map(day=>`<div class="day"><span>${e(day.day)}</span><progress class="bar" max="${e(day.planned || 1)}" value="${e(day.passed)}" aria-label="Daily clean planned tests"></progress><span>${e(rate(day.passed, day.planned))}</span></div>`).join('') || '<p>No runs recorded.</p>'}</div>
  <h2>Weekly trend (UTC, week starting Monday)</h2>
  ${table(['Week','Runs','Clean runs','Clean planned tests'],d.weeks.map(w=>[w.week,w.runs,rate(w.clean,w.runs),rate(w.passed,w.planned)]))}
  <h2>${includeClean ? 'All observed tests' : 'Most problematic tests'}</h2>
  <p>${includeClean ? link('/','Show only issues') : link('/?view=all','Include clean tests and files')} · Up to 100 tests ranked by non-clean observations. First and last issue commits in this window are observed associations, not proof of causation.</p>
  ${table(['Project / file / test','Planned','Clean','Failed','Flaky','Missing','Skipped','Incomplete','First issue commit','Last issue commit'],d.tests.map(t=>[ [t.project||'default',t.file,t.titlePath.join(' › ')].join(' / '),t.planned,rate(t.clean,t.planned),t.failing,t.flaky,t.missing,t.skipped,t.incomplete,t.firstIssueCommit,t.lastIssueCommit]), (_,i,rowIndex)=>i===0 ? testUrl(d.tests[rowIndex].testId) : null,testEmpty)}
  <h2>${includeClean ? 'All observed files' : 'Files with issues'}</h2><p>Up to 30 files ranked by non-clean planned observations, across projects.</p>${table(['File','Planned','Clean','Issues','Failed','Flaky','Missing','Skipped','Incomplete'],d.files.map(f=>[f.file,f.planned,rate(f.planned-f.issues,f.planned),f.issues,f.failing,f.flaky,f.missing,f.skipped,f.incomplete]),undefined,fileEmpty)}
  <h2>Recent runs</h2>${table(['Recorded (UTC)','Run','Commit','Audit','Clean / planned','Runner errors'],d.recentRuns.map(r=>[utc(r.recordedAt),r.runId,r.commit,r.ok?'PASS':'FAIL',r.counts.passed+' / '+r.planned,r.runnerErrors]), (row,i)=>i===1 ? runUrl(row[1]) : null)}
  `);
}

function renderRun(d) {
  const pages = Math.max(1, Math.ceil(d.total / 100));
  return layout('RunRoster — Run details', `<header><h1>Run details</h1><a href="/">Back to dashboard</a></header>
  <p>Stream: <strong>${e(d.stream)}</strong> · Run: <strong>${e(d.runId)}</strong></p>
  <p>Commit: ${e(d.commit)} · Recorded (UTC): ${e(utc(d.recordedAt))}</p>
  <div class="cards">${[['Audit',d.ok?'PASS':'FAIL'],['Planned',d.planned],['Reported',d.reported],['Clean',rate(d.counts.passed,d.planned)],['Runner errors',d.runnerErrors]].map(([name,value])=>'<div class="card">'+e(name)+'<b>'+e(value)+'</b></div>').join('')}</div>
  ${d.legacy ? '<p class="notice">Legacy record: only issue identities were stored. Successful tests are not available.</p>' : ''}
  <h2>Test outcomes</h2><p>Issues first · ${e(d.total)} recorded identities · Page ${e(d.page)} of ${e(pages)}</p>
  ${table(['Outcome','Project','File','Test'],d.tests.map(t=>[t.kind,t.project||'default',t.file,t.titlePath.join(' › ')]))}
  <p>${d.page>1?link(runUrl(d.runId,d.page-1),'Previous')+' · ':''}${d.page<pages?link(runUrl(d.runId,d.page+1),'Next'):''}</p>`);
}

function renderTest(d) {
  const total = d.observations.length;
  const cards = [['Planned observations',total],['Clean',rate(d.counts.passed,total)],
    ['Failed',d.counts.failing],['Flaky',d.counts.flaky],['Missing',d.counts.missing],
    ['Skipped',d.counts.skipped],['Incomplete',d.counts.incomplete]];
  return layout('RunRoster — Test history', `<header><h1>Test history</h1><a href="/">Back to dashboard</a></header>
  <p>Stream: <strong>${e(d.stream)}</strong> · Project: ${e(d.project||'default')} · File: ${e(d.file)}</p>
  <h2>${e(d.titlePath.join(' › '))}</h2>
  <div class="cards">${cards.map(([name,value])=>'<div class="card">'+e(name)+'<b>'+e(value)+'</b></div>').join('')}</div>
  <p>Latest 100 recorded audits, newest first. Only this test's planned observations count. Runs where the test was not planned and older aggregate-only records are excluded. A commit is an observed association, not proof of cause.</p>
  <h2>Observations</h2>
  ${table(['Recorded (UTC)','Run','Commit','Outcome','Run audit'],d.observations.map(r=>[utc(r.recordedAt),r.runId,r.commit,r.kind,r.ok?'PASS':'FAIL']), (row,i)=>i===1 ? runUrl(row[1]) : null)}`);
}

function route(raw) {
  if (raw === '/') return { overview: true, includeClean: false };
  if (raw === '/?view=all') return { overview: true, includeClean: true };
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  if (raw.startsWith('/test?')) {
    const params = new URL(raw, 'http://127.0.0.1').searchParams;
    const id = params.get('test');
    return /^[a-f0-9]{64}$/.test(id ?? '') && [...params].length === 1 ? { testId: id } : null;
  }
  if (!raw.startsWith('/run?')) return null;
  const url = new URL(raw, 'http://127.0.0.1');
  const id = url.searchParams.get('run');
  const page = url.searchParams.get('page') ?? '1';
  if (!label(id) || url.searchParams.getAll('run').length !== 1 ||
      url.searchParams.getAll('page').length > 1 ||
      [...url.searchParams.keys()].some(k => !['run','page'].includes(k)) ||
      !/^[1-9]\d{0,5}$/.test(page)) return null;
  return { id, page: Number(page) };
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
      const target = route(req.url);
      if (req.headers.host !== '127.0.0.1:' + bound || req.method !== 'GET' || !target) {
        res.writeHead(404, headers).end('Not found'); return;
      }
      if (active) { res.writeHead(503, headers).end('Refresh in a moment'); return; }
      active = true;
      let client;
      let status = 200, body, contentType = 'text/html; charset=utf-8';
      try {
        client = connection();
        await client.connect();
        const data = target.overview ? await analytics(client, stream, target.includeClean) :
          target.testId ? await testDetails(client, stream, target.testId) :
          await runDetails(client, stream, target.id, target.page);
        if (!data || (target.id && target.page > Math.max(1, Math.ceil(data.total / 100)))) {
          status = 404; body = 'Record or page not found'; contentType = 'text/plain; charset=utf-8';
        } else {
          body = target.overview ? render(data, target.includeClean) : target.testId ? renderTest(data) : renderRun(data);
        }
      } catch {
        status = 503; body = 'Cannot read history. Check your database connection and schema.'; contentType = 'text/plain; charset=utf-8';
      } finally {
        if (client) await client.end().catch(()=>{});
        active = false;
      }
      // Release the connection/lock before a client can navigate to another page.
      res.writeHead(status, { ...headers, 'Content-Type': contentType }).end(body);
    });
    server.on('error', () => { console.error('Dashboard could not listen on the requested port'); process.exitCode = 2; });
    server.listen(port, '127.0.0.1', () => console.log('Dashboard: http://127.0.0.1:' + server.address().port + '/'));
  } catch {
    console.error('Dashboard startup failed; check the database URL and run history init');
    process.exitCode = 2;
  }
}
