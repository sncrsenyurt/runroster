import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connection } from './database.mjs';
import { analytics, testDetails } from './analytics.mjs';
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
  // A fixed UTC instant near midnight distinguishes UTC from the database
  // and dashboard process time zones. All three views must agree.
  const fixedUtc = '2026-01-04T23:59:30.123Z';
  await db.query('UPDATE runroster_history_v1 SET recorded_at = $1 WHERE stream = $2 AND run_id = $3',
    [fixedUtc,stream,'clean']);
  const legacyUtc = '2025-12-25T00:01:00.000Z';
  await db.query('UPDATE runroster_history_v1 SET recorded_at = $1 WHERE stream = $2 AND run_id = $3',
    [legacyUtc,stream,'legacy']);
  const stats = await analytics(db,stream);
  assert.equal(stats.runs,5);
  assert.equal(stats.legacyRuns,1);
  assert.equal(stats.observations,12);
  assert.equal(stats.cleanObservations,6);
  assert.equal(stats.flakyObservations,1);
  assert.equal(stats.failingObservations,1);
  assert.equal(stats.missingObservations,2);
  assert.equal(stats.skippedObservations,2);
  assert.equal(stats.incompleteObservations,0);
  assert.deepEqual(stats.files,[{file:'settings.spec.ts',planned:12,issues:6,
    failing:1,flaky:1,missing:2,skipped:2,incomplete:0}]);
  assert.equal(stats.tests.length,3);
  assert.ok(stats.tests.some(t=>t.missing===2 && t.firstIssueCommit==='bbbbbbb' && t.lastIssueCommit==='ccccccc'));
  assert.equal(stats.days.reduce((n,d)=>n+d.runs,0),5);
  assert.equal(stats.weeks.reduce((n,d)=>n+d.runs,0),5);
  // Both trends must use the same observed-test denominator as the cards.
  // A legacy-only day/week counts as a run, but has no test-level rate.
  for (const buckets of [stats.days, stats.weeks]) {
    assert.equal(buckets.reduce((n,d)=>n+d.planned,0),stats.observations);
    assert.equal(buckets.reduce((n,d)=>n+d.passed,0),stats.cleanObservations);
  }
  assert.deepEqual(stats.days.find(d=>d.day==='2025-12-25'),
    {day:'2025-12-25',runs:1,clean:1,planned:0,passed:0});
  assert.deepEqual(stats.weeks.find(w=>w.week==='2025-12-22'),
    {week:'2025-12-22',runs:1,clean:1,planned:0,passed:0});
  assert.equal((await analytics(db,stream+'-other')).runs,0);
  server = spawn(process.execPath,['examples/history/dashboard.mjs',stream,'0'],{cwd:base,env:{...process.env,TZ:'America/Los_Angeles',PGOPTIONS:'-c timezone=Asia/Tokyo'},stdio:['ignore','pipe','pipe']});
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
  assert.match(html,/Missing observations<b>2<\/b>/);
  assert.match(html,/Skipped observations<b>2<\/b>/);
  assert.match(html,/Incomplete observations<b>0<\/b>/);
  assert.match(html,/<td>settings\.spec\.ts<\/td><td>12<\/td><td>50\.0%<\/td><td>6<\/td><td>1<\/td><td>1<\/td><td>2<\/td><td>2<\/td><td>0<\/td>/);
  assert.match(html,/50\.0%/);
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>/);
  assert.match(html,/Weekly trend/);
  assert.match(html,/<span>2026-01-04<\/span>/);
  assert.match(html,/<td>2025-12-29<\/td>/);
  assert.match(html,/<span>2025-12-25<\/span>.*?<span>—<\/span>/);
  assert.match(html,/<td>2025-12-22<\/td><td>1<\/td><td>100\.0%<\/td><td>—<\/td>/);
  assert.ok(html.includes('<td>'+fixedUtc+'</td><td><a href="/run?run=clean&amp;page=1">clean</a>'));
  const cleanPage = await (await fetch(url+'run?run=clean')).text();
  assert.ok(cleanPage.includes('Recorded (UTC): '+fixedUtc));
  const missingTest = stats.tests.find(t=>t.missing===2);
  assert.match(missingTest.testId,/^[a-f0-9]{64}$/);
  assert.equal(new Set(stats.tests.map(t=>t.testId)).size,3);
  const testPath = 'test?test='+missingTest.testId;
  assert.ok(html.includes('href="/'+testPath+'"'));
  const testResponse = await fetch(url+testPath);
  assert.equal(testResponse.status,200);
  const testPage = await testResponse.text();
  assert.match(testPage,/Test history/);
  assert.match(testPage,/session requires sign-in/);
  assert.ok(testPage.includes('<td>'+fixedUtc+'</td><td><a href="/run?run=clean&amp;page=1">clean</a>'));
  assert.match(testPage,/50\.0%/);
  assert.equal((testPage.match(/<td>missing<\/td>/g)||[]).length,2);
  assert.equal((testPage.match(/<td>passed<\/td>/g)||[]).length,2);
  assert.match(testPage,/href="\/run\?run=missing-2&amp;page=1"/);
  assert.match(testPage,/ccccccc/);
  assert.doesNotMatch(testPage,/<td>legacy<\/td>/);
  assert.equal((await fetch(url+'test?test=garbage')).status,404);
  assert.equal((await fetch(url+'test?test='+'0'.repeat(64))).status,404);
  assert.equal((await fetch(url+testPath+'&test='+missingTest.testId)).status,404);
  assert.equal((await fetch(url+testPath+'&stream=other')).status,404);
  // The same identity in an unplanned observation or another stream must not
  // change the test's denominator, counts, or displayed commits.
  const identity = {project:missingTest.project,file:missingTest.file,titlePath:missingTest.titlePath};
  for (const [target,run,kind] of [[stream,'unplanned-only','unplanned'],[stream+'-other','other-test','failing']]) {
    await db.query(`INSERT INTO runroster_history_v1
      (stream,run_id,audit_ok,planned,reported,runner_errors,counts,issues,test_outcomes)
      VALUES ($1,$2,false,1,1,0,'{"passed":0}','[]',$3)`,[target,run,JSON.stringify([{kind,...identity}])]);
  }
  const afterUnplanned = await analytics(db,stream);
  assert.deepEqual(afterUnplanned.files,stats.files);
  assert.equal(afterUnplanned.missingObservations,2);
  assert.equal(afterUnplanned.failingObservations,1);
  const unchanged = await testDetails(db,stream,missingTest.testId);
  assert.equal(unchanged.observations.length,4);
  assert.equal(unchanged.counts.missing,2);
  const afterOther = await (await fetch(url+testPath)).text();
  assert.doesNotMatch(afterOther,/unplanned-only|other-test/);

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
  // Real interrupted execution report: incomplete is tracked distinctly,
  // including in a file's total issue count.
  const interrupted = JSON.parse(readFileSync(join(base,'examples/complete.json'),'utf8'));
  interrupted.suites[0].specs[0].tests[0].results[0].status = 'interrupted';
  const interruptedFile = join(temp,'interrupted.json');
  writeFileSync(interruptedFile,JSON.stringify(interrupted));
  record('interrupted',interruptedFile,1,'eeeeeee');
  const interruptedStats=await analytics(db,stream);
  assert.equal(interruptedStats.incompleteObservations,1);
  assert.deepEqual(interruptedStats.files,[{file:'settings.spec.ts',planned:15,issues:7,
    failing:1,flaky:1,missing:2,skipped:2,incomplete:1}]);
  const interruptedOverview=await (await fetch(url)).text();
  assert.match(interruptedOverview,/Incomplete observations<b>1<\/b>/);
  assert.match(interruptedOverview,/<td>settings\.spec\.ts<\/td><td>15<\/td><td>53\.3%<\/td><td>7<\/td><td>1<\/td><td>1<\/td><td>2<\/td><td>2<\/td><td>1<\/td>/);
  const marker = 'other-private-run';
  await db.query(`INSERT INTO runroster_history_v1
    (stream,run_id,audit_ok,planned,reported,runner_errors,counts,issues)
    VALUES ($1,$2,true,1,1,0,'{"passed":1}','[]')`,[stream+'-other',marker]);
  assert.equal((await fetch(url+'run?run='+marker)).status,404);

  // Check these two identities before the 205-test fixture fills the
  // overview's top-100 limit; tie ordering can vary with DB collation.
  const special = {kind:'missing',project:'<script>',file:'same/name.spec.js',titlePath:['x / y <script>']};
  await db.query(`INSERT INTO runroster_history_v1
    (stream,run_id,audit_ok,planned,reported,runner_errors,counts,issues,test_outcomes)
    VALUES ($1,'special',false,2,0,0,'{"passed":0}','[]',$2)`,
    [stream,JSON.stringify([special,{...special,project:'another'}])]);
  const specialTests = (await analytics(db,stream)).tests.filter(t=>t.file===special.file);
  assert.equal(specialTests.length,2);
  assert.notEqual(specialTests[0].testId,specialTests[1].testId);
  const specialId=specialTests.find(t=>t.project===special.project).testId;
  const specialPage=await (await fetch(url+'test?test='+specialId)).text();
  assert.match(specialPage,/x \/ y &lt;script&gt;/);
  assert.doesNotMatch(specialPage,/<script>/);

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
  // The very same identity outside the latest 100 audits is not included.
  // Use a separate synthetic stream to preserve the earlier page assertions.
  const windowStream = stream+'-window';
  await db.query(`INSERT INTO runroster_history_v1
    (stream,run_id,recorded_at,audit_ok,planned,reported,runner_errors,counts,issues,test_outcomes)
    SELECT $1,'run-'||g, TIMESTAMPTZ '2026-01-01' + g * INTERVAL '1 minute',
      true,1,1,0,'{"passed":1}','[]',$2
    FROM generate_series(1,101) AS g`, [windowStream,JSON.stringify([{kind:'passed',...identity}])]);
  assert.equal((await analytics(db,windowStream)).tests.length,0);
  assert.equal((await analytics(db,windowStream)).files.length,0);
  const windowStats = await analytics(db,windowStream,true);
  assert.equal(windowStats.tests[0].testId,missingTest.testId);
  const windowDetails = await testDetails(db,windowStream,missingTest.testId);
  assert.equal(windowDetails.observations.length,100);
  assert.equal(windowDetails.observations[0].runId,'run-101');
  assert.equal(windowDetails.observations.at(-1).runId,'run-2');
  // Issue ranking must omit clean-only tests and files without hiding them
  // from an explicit all-observations view. Use a clean-only fixture stream.
  const cleanIdentity = {kind:'passed',project:'chromium',file:'clean-only.spec.ts',titlePath:['always green']};
  await db.query(`INSERT INTO runroster_history_v1
    (stream,run_id,audit_ok,planned,reported,runner_errors,counts,issues,test_outcomes)
    VALUES ($1,'green-only',true,1,1,0,'{"passed":1}','[]',$2)`,
    [stream,JSON.stringify([cleanIdentity])]);
  const defaultStats = await analytics(db,stream);
  assert.ok(defaultStats.tests.every(t=>t.clean<t.planned));
  assert.ok(defaultStats.files.every(f=>f.issues>0));
  const overview = await (await fetch(url)).text();
  assert.doesNotMatch(overview,/clean-only\.spec\.ts/);
  assert.match(overview,/href="\/\?view=all"/);
  const all = await (await fetch(url+'?view=all')).text();
  assert.match(all,/All observed tests/);
  // The all view is ranked and bounded; a clean test may be pushed out
  // of its first 100 rows, so verify the files table and clean-only case.
  assert.match(all,/clean-only\.spec\.ts/);
  assert.equal((await fetch(url+'?view=all&stream=other')).status,404);
  assert.equal((await fetch(url+'?view=all&view=all')).status,404);
  // Only delete synthetic records in this test's unique stream.
  await db.query("DELETE FROM runroster_history_v1 WHERE stream=$1 AND run_id NOT IN ('green-only','legacy')",[stream]);
  const green = await (await fetch(url)).text();
  assert.match(green,/No test issues in this window/);
  assert.match(green,/No file issues in this window/);
  const greenAll = await (await fetch(url+'?view=all')).text();
  assert.match(greenAll,/always green/);
  const greenId = (await analytics(db,stream,true)).tests[0].testId;
  assert.match(greenAll,new RegExp('href="/test\\?test='+greenId+'"'));
  assert.equal((await fetch(url+'test?test='+greenId)).status,200);
  await db.query("DELETE FROM runroster_history_v1 WHERE stream=$1 AND run_id='green-only'",[stream]);
  const legacyOnly = await (await fetch(url)).text();
  assert.match(legacyOnly,/No test-level observations yet/);
  console.log('Analytics smoke passed: test denominators, missing/flaky/failing, legacy exclusion, commits, daily/weekly, HTML, UTC timestamps, run detail pagination, per-test history window and stream isolation.');
} finally {
  if(server && server.exitCode===null){server.kill();await once(server,'exit');}
  if(db) await db.end();
  rmSync(temp,{recursive:true,force:true});
}
