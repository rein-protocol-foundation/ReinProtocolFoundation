// Optional integration test. Never accept an existing database, URL or TCP connection.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

for (const name of Object.keys(process.env)) if (name.startsWith('PG')) delete process.env[name]
const { Client } = createRequire(import.meta.url)('pg')
const read = path => readFileSync(join(import.meta.dirname, '..', path), 'utf8')
const dir = mkdtempSync(join(tmpdir(), 'rehearsal-'))
const clients = []
const ctl = (...args) => execFileSync('pg_ctl', ['-D', dir, '-t', '10', ...args], { timeout: 15000 })
const start = () => ctl('-l', dir + '/server.log', '-o', '-c listen_addresses= -c unix_socket_directories=.', 'start')
async function open() {
  const client = new Client({ host: dir, database: 'postgres', user: 'postgres',
    connectionTimeoutMillis: 3000, statement_timeout: 6000 })
  clients.push(client)
  await client.connect()
  return client
}

const actor = "'73000000-0000-4000-8000-000000000001'"
const permit = "'73000000-0000-4000-8000-000000000003'"
const call = args => `select dev_budget_rehearsal(${actor},${args}) as result`
const reserve = n => call(`'reserve',${permit},1,p_slot=>${n}`)
const view = call("'view'")
const review = call(`'review',${permit},1,p_held=>1000,p_manual=>1,p_operator=>'mac_mini_codex_for_admin'`)
const inspect = async client => (await client.query(view)).rows[0].result

async function waitForLock(observer, holder, waiter) {
  for (let i = 0; i < 100; i++) {
    const { rows } = await observer.query('select $1::int=any(pg_blocking_pids($2)) as blocked',
      [holder.processID, waiter.processID])
    if (rows[0].blocked) return
    await delay(10)
  }
  assert.fail('expected lock contention')
}

async function check() {
  const db = await open()
  const first = await open()
  const second = await open()
  assert.equal((await db.query("select from pg_available_extensions where name='pg_cron'")).rowCount, 0)
  await db.query(read('scripts/run-identity-db-tests.mjs').split('const BOOTSTRAP_SQL = `')[1].split('`')[0])
  for (const file of readdirSync(join(import.meta.dirname, '../supabase/migrations')).sort()) {
    if (file.endsWith('.sql')) await db.query(read('supabase/migrations/' + file))
  }
  // A pre-existing official balance must survive. It cannot fund the rehearsal.
  await db.query("insert into dev_rein_fund_snapshots(currency,available_minor,recorded_by) values ('USD',1,'fixture')")
  const original = (await db.query('select * from dev_rein_fund_snapshots')).rows
  const fixture = read('supabase/tests/budget_rehearsals.sql')
  await db.query(fixture)
  await db.query(fixture.split('-- Race fixture boundary.')[0] + '\ncommit;')
  await first.query('set role service_role')
  await second.query('set role service_role')
  await first.query(call(`'open',${permit},0,1000,array[600,600,400]`))
  async function race(sql, waitingSql, end = 'commit') {
    await first.query('begin')
    await first.query(sql)
    const pending = second.query(waitingSql)
    pending.catch(() => {}) // inspect the lock before awaiting the result
    await waitForLock(db, first, second)
    await first.query(end)
    assert.ok((await pending).rows[0].result.simulationOnly)
  }
  await second.query('begin')
  await race(reserve(1),reserve(2),'rollback')
  assert.equal((await inspect(second)).rounds[1].held,600)
  await second.query('rollback')
  assert.deepEqual((await inspect(first)).rounds.map(r=>r.outcome),['pending','pending','pending'])
  await first.query('begin isolation level repeatable read')
  assert.equal((await first.query(reserve(1))).rows[0].result,null)
  await first.query('rollback')
  await race(reserve(1),reserve(2))
  await race(reserve(3),reserve(3))
  const reserved = await inspect(first)
  assert.deepEqual(reserved.rounds.map(r=>r.held),[600,0,400])
  assert.equal(reserved.rounds[1].outcome,'manual_review')
  await race(review,review)
  const checked = await inspect(first)
  assert.ok(checked.reviewedAt)
  await Promise.all(clients.splice(0).map(c=>c.end()))
  ctl('-m','fast','stop')
  start()
  const fresh = await open()
  assert.deepEqual(await inspect(fresh),checked)
  assert.equal((await fresh.query('select count(*) from budget_rehearsal.dev_review')).rows[0].count,'1')
  assert.deepEqual((await fresh.query('select * from dev_rein_fund_snapshots')).rows,original)
  assert.equal((await fresh.query('select from prod_rein_fund_snapshots')).rowCount,0)
  for (const name of ['event_budgets','rein_proposals','rein_polls','rein_ballots','admin_audit_log']) {
    for (const prefix of ['dev_', 'prod_']) {
      assert.equal((await fresh.query('select from ' + prefix + name)).rowCount,0,name)
    }
  }
  for (const prefix of ['dev_', 'prod_']) {
    for (const name of ['round','snapshot','ballot','release','review_receipt','review_decision']) {
      assert.equal((await fresh.query('select from events_vote.' + prefix + name)).rowCount,0,name)
    }
  }
  const other = await open()
  await other.query('set role service_role')
  const issuer = await open()
  const issue = duration => `insert into budget_rehearsal.dev_permit(admin_id,approval_reference,valid_until)
    values (${actor},'fresh synthetic approval',clock_timestamp()+interval '${duration}') returning id`
  const revoke = id => `update budget_rehearsal.dev_permit set revoked_at=clock_timestamp() where id=${id}`

  // A queued read must lose access once revocation commits.
  await fresh.query('begin')
  await fresh.query(revoke(permit))
  const blocked = other.query(view)
  await waitForLock(issuer, fresh, other)
  await fresh.query('commit')
  assert.equal((await blocked).rows[0].result,null)
  await assert.rejects(fresh.query(`update budget_rehearsal.dev_permit set revoked_at=null where id=${permit}`), { code: '23514' })

  // Two new authorizations race for the same Admin. Exactly one can commit.
  await fresh.query('begin')
  const next = (await fresh.query(issue('1 hour'))).rows[0].id
  const duplicate = assert.rejects(issuer.query(issue('1 hour')), { code: '23505' })
  await waitForLock(other, fresh, issuer)
  await fresh.query('commit')
  await duplicate
  assert.deepEqual(await inspect(other), { simulationOnly:true, permit:next, run:0, available:null, rounds:[], reviewedAt:null })
  assert.equal((await other.query(call(`'open','${next}',0,10,array[3,7]`))).rows[0].result.run,1)
  for (const sql of [call(`'view',${permit}`),call(`'open',${permit},1,100,array[1,2]`),reserve(1),review]) {
    assert.equal((await other.query(sql)).rows[0].result,null)
  }
  const restarted = await inspect(other)
  assert.equal(restarted.reviewedAt,null)
  assert.deepEqual(restarted.rounds.map(r=>r.outcome),['pending','pending'])
  assert.equal((await fresh.query(`select from budget_rehearsal.dev_receipt where permit_id=${permit}`)).rowCount,3)
  assert.equal((await fresh.query(`select from budget_rehearsal.dev_review where permit_id=${permit}`)).rowCount,1)

  // A short-lived permit expires while a write waits. Expiry alone cannot free its slot.
  await fresh.query(revoke(`'${next}'`))
  const short = (await fresh.query(issue('500 milliseconds'))).rows[0].id
  await fresh.query('begin')
  await fresh.query('select from budget_rehearsal.dev_permit where id=$1 for update',[short])
  const expired = other.query(call(`'open','${short}',0,100,array[1,2]`))
  await waitForLock(issuer, fresh, other)
  await delay(550)
  await fresh.query('commit')
  assert.equal((await expired).rows[0].result,null)
  assert.equal(await inspect(other),null)
  await assert.rejects(issuer.query(issue('1 hour')), { code: '23505' })
  await fresh.query(revoke(`'${short}'`))
  await issuer.query(issue('1 hour'))
  assert.equal((await inspect(other)).run,0)
  assert.deepEqual((await fresh.query('select * from dev_rein_fund_snapshots')).rows,original)
  console.log('PASS budget rehearsal SQL, role gates, contention, rollback, restart, reauthorization, replay and isolation')
}
let attempted = false
try {
  execFileSync('initdb', ['-D', dir, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'], { timeout: 30000 })
  attempted = true
  start()
  await check()
} finally {
  await Promise.allSettled(clients.map(client => client.end()))
  if (attempted) ctl('-m', 'fast', 'stop')
  rmSync(dir, { recursive: true })
}
