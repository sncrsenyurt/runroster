import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connection } from './database.mjs';
import { analytics } from './analytics.mjs';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../../', import.meta.url));
const stream = 'analytics-' + randomUUID() + '<script>';
const temp = mkdtempSync(join(tmpdir(), 'rr-dashboard-'));
let server, db;
const cmd = (args, status = 0, commit = '') => {
  const result = spawnSync(process.execPath, ['examples/history/history.mjs', ...args], {
    cwd: base, env: {...process.env, RUNROSTER_COMMIT_SHA: commit},
    encoding:'utf8', timeout: 30000
  });
  assert.equal(result.status, status, result.stderr);
};
try {
  cmd(['init']);
  const record = (run, file, status, commit) =>
    cmd(['record', stream, run, 'examples/plan.json', file], status, commit);
  record('clean', 'examples/complete.json', 0, 'aaaaaaa');
  record('missing-1', 'examples/partial.json', 1, 'bbbbbbb');
  record('missing-1', 'examples/partial.json', 1, 'bbbbbbb');
  record('missing-2','examples/partial.json',1,'ccccccc');
  const flaky = JSON.parse(readFileSync(join(base,'examples/complete.json'),'utf8'));
  const one = flaky.suites[0].specs[0].tests[0];
  one.status = 'flaky'; one.results.unshift({status:'failed'});
  const two = flaky.suites[0].specs[1].tests[0];
  two.status = 'unexpected'; two.results[0].status = 'failed';
  const f = join(temp,'flaky.json'); writeFileSync(f,JSON.stringify(flaky));
  record('flaky', f, 1, 'ddddddd');
  db = connection(); await db.connect();
  // Simulate a record made before test-level analytics existed.
  await db.query(`INSERT INTO runroster_history_v1
    (stream,run_id,audit_ok,planned,reported,runner_errors,counts,issues)
    VALUES ($1,'legacy',true,3,3,0,'{"passed":3}','[]')`,[stream]);
  const stats = await analytics(db,stream);
  assert.equal(stats.runs,5);
  assert.equal(stats.legacyRuns,1);
  assert.equal(stats.observations,12);
  assert.equal(stats.cleanObservations,6);
  assert.equal(stats.flakyObservations,1);
  assert.equal(stats.failingObservations,1);
  assert.equal(stats.tests.length,3);
  assert.ok(stats.tests.some(t=>t.missing===2 && t.firstIssueCommit==='bbbbbbb' && t.lastIssueCommit==='ccccccc'));
  assert.equal(stats.days.reduce((n,d)=>n+d.runs,0),5);
  assert.equal(stats.weeks.reduce((n,d)=>n+d.runs,0),5);
  assert.equal((await analytics(db,stream+'-other')).runs,0);
  server = spawn(process.execPath,['examples/history/dashboard.mjs',stream,'0'],{cwd:base,env:process.env,stdio:['ignore','pipe','pipe']});
  const url = await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Dashboard startup timeout')),20000);
    let data='';
    server.stdout.on('data', chunk=>{
      data+=chunk;
      const found=data.match(/Dashboard: (http:\/\/127\.0\.0\.1:\d+\/)/);
      if(found){clearTimeout(timer);resolve(found[1]);}
    });
    server.once('exit',code=>{clearTimeout(timer);reject(new Error('Dashboard exited '+code));});
  });
  const response = await fetch(url);
  assert.equal(response.status,200);
  assert.ok(response.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  const html=await response.text();
  assert.match(html,/RunRoster QA Analytics/);
  assert.match(html,/Most problematic tests/);
  assert.match(html,/50\.0%/);
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>/);
  assert.match(html,/Weekly trend/);
  assert.equal((await fetch(url+'unknown')).status,404);
  assert.match(html,/href="\/run\?run=missing-1&amp;page=1"/);
  const failed = await fetch(url+'run?run=flaky&page=1');
  assert.equal(failed.status,200);
  const failurePage = await failed.text();
  assert.match(failurePage,/Run details/);
  assert.match(failurePage,/ddddddd/);
  assert.match(failurePage,/<td>flaky<\/td>/);
  assert.match(failurePage,/<td>failing<\/td>/);
  assert.match(failurePage,/<td>passed<\/td>/);
  assert.match(await (await fetch(url+'run?run=legacy')).text(),/Legacy record/);
  assert.equal((await fetch(url+'run?run=flaky&page=2')).status,404);
  assert.equal((await fetch(url+'run?run=flaky&page=0')).status,404);
  assert.equal((await fetch(url+'run?run=flaky&run=legacy')).status,404);
  assert.equal((await fetch(url+'run?run=flaky&stream=other')).status,404);
  const marker = 'other-private-run';
  await db.query(`INSERT INTO runroster_history_v1
    (stream,run_id,audit_ok,planned,reported,runner_errors,counts,issues)
    VALUES ($1,$2,true,1,1,0,'{"passed":1}','[]')`,[stream+'-other',marker]);
  assert.equal((await fetch(url+'run?run='+marker)).status,404);

  const large = Array.from({length:205},(_,i)=>({
    kind:i%2?'missing':'passed',project:'chromium',file:'bulk.spec.ts',
    titlePath:['case '+i+' <script>']
  }));
  const unsafeId = 'large & <script>';
  await db.query(`INSERT INTO runroster_history_v1
    (stream,run_id,audit_ok,planned,reported,runner_errors,counts,issues,test_outcomes)
    VALUES ($1,$2,false,205,103,0,'{"passed":103}','[]',$3)`,
    [stream,unsafeId,JSON.stringify(large)]);
  const path = 'run?run='+encodeURIComponent(unsafeId);
  const first = await (await fetch(url+path)).text();
  assert.match(first,/Page 1 of 3/);
  assert.equal((first.match(/<td>missing<\/td>/g)||[]).length,100);
  assert.doesNotMatch(first,/<script>/);
  assert.match(first,/&lt;script&gt;/);
  const second = await (await fetch(url+path+'&page=2')).text();
  assert.equal((second.match(/<td>missing<\/td>/g)||[]).length,2);
  assert.equal((second.match(/<td>passed<\/td>/g)||[]).length,98);
  const last = await (await fetch(url+path+'&page=3')).text();
  assert.equal((last.match(/<td>passed<\/td>/g)||[]).length,5);
  assert.equal((await fetch(url+path+'&page=4')).status,404);
  console.log('Analytics smoke passed: test denominators, missing/flaky/failing, legacy exclusion, commits, daily/weekly, HTML, run detail pagination and stream isolation.');
} finally {
  if(server && server.exitCode===null){server.kill();await once(server,'exit');}
  if(db) await db.end();
  rmSync(temp,{recursive:true,force:true});
}
