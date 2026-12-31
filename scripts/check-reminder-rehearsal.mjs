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

const id = n => "'72000000-0000-4000-8000-" + String(n).padStart(12, '0') + "'"
const call = (n, op, version, hours = 'null') =>
  `select dev_reminder_rehearsal(${id(n)},${id(1)},'${op}',${version},null,${hours}) as result`
const publish = n => `update dev_events set publication_status='published',published_at=clock_timestamp() where id=${id(n)}`

async function check() {
  const db = await open()
  const other = await open()
  const bootstrap = read('scripts/run-identity-db-tests.mjs').split('const BOOTSTRAP_SQL = `')[1].split('`')[0]
  await db.query(bootstrap)
  for (const file of readdirSync(join(import.meta.dirname, '../supabase/migrations')).sort()) {
    if (file.endsWith('.sql')) await db.query(read('supabase/migrations/' + file))
  }
  const fixture = read('supabase/tests/reminder_rehearsals.sql')
  await db.query(fixture)
  await db.query(fixture.split('-- Race fixture boundary.')[0] + '\ncommit;')

  // Pin the old view *before* enrollment commits. A lock-only change on
  // dev_events leaves its old tuple visible to this transaction.
  const where = ' where id=' + id(14)
  const before = (await db.query('select xmin, * from dev_events' + where)).rows[0]
  await other.query('begin isolation level repeatable read')
  await other.query('set local role service_role')
  assert.equal((await other.query('select attendance_status from dev_events' + where)).rows[0].attendance_status, 'closed')
  await db.query('select pg_temp.enroll(14)')
  for (const sql of [
    "update dev_events set attendance_status='open'" + where,
    "update dev_events set attendance_status='waitlist'" + where,
    "update dev_events set publication_status='archived'" + where,
    "update dev_events set publication_status='cancelled'" + where,
    'update dev_events set published_at=now()' + where,
    'update dev_events set id=' + id(99) + where,
    publish(14),
    'delete from dev_events' + where,
  ]) {
    await other.query('savepoint stale')
    await assert.rejects(other.query(sql), e => e.code === '40001', sql)
    await other.query('rollback to stale')
  }
  await other.query('rollback')
  assert.deepEqual((await db.query('select xmin, * from dev_events' + where)).rows[0], before)
  await assert.rejects(db.query('delete from dev_events' + where), e => e.code === '23514')
  assert.equal((await db.query('select state from reminder_rehearsal.dev_visibility where event_id=' + id(14))).rows[0].state, 'protected')

  async function race(first, second, expected, rollback = false) {
    await db.query('begin')
    await db.query(first)
    const pending = other.query(second).then(r => r.command === 'UPDATE' ? r.rowCount : r.rows[0].result, e => e.code)
    let blocked = false
    for (let i = 0; i < 100 && !blocked; i++) {
      const result = await db.query('select pg_backend_pid()=any(pg_blocking_pids($1)) waiting', [other.processID])
      blocked = result.rows[0].waiting
      if (!blocked) await delay(10)
    }
    await db.query(rollback ? 'rollback' : 'commit')
    assert.equal(blocked, true)
    assert.equal(await pending, expected)
  }
  await race('select pg_temp.enroll(11)', publish(11), '23514')
  await race('select pg_temp.enroll(12)', publish(12), 1, true)
  await race(publish(13), `insert into reminder_rehearsal.dev_permit
    (event_id,session_id,owner_id,approval_reference,history_reference,valid_until)
    values(${id(13)},${id(23)},${id(1)},'test','attested',now()+interval '8 days')`, 'P0002')
  await db.query(call(11,'start',1))
  await race(call(11,'simulate',2,24), call(11,'simulate',2,24), null)
  await race(call(11,'cancel',3), call(11,'simulate',3,2), null)
  await race(call(11,'restore',4), call(11,'restore',4), null)
  await race('update dev_admin_users set active=false where user_id=' + id(1), call(11,'simulate',5,2), null)
  await db.query('update dev_admin_users set active=true where user_id=' + id(1))
  // A verified session has seen an active user. Commit revocation while
  // the server's conditional last-seen update is waiting on that exact row.
  await other.query('set role service_role')
  const admin = ' where user_id=' + id(1)
  const touch = "update dev_admin_users set email='session@example.invalid',last_seen_at=clock_timestamp()" +
    admin + ' and active=true returning active'
  const beforeLogin = (await other.query('select * from dev_admin_users' + admin)).rows[0]
  assert.equal(beforeLogin.active, true)
  await race('update dev_admin_users set active=false' + admin, touch, 0)
  assert.deepEqual((await other.query('select * from dev_admin_users' + admin)).rows[0], { ...beforeLogin, active: false })
  assert.equal((await other.query(call(11,'view','null'))).rows[0].result, null)
  assert.equal((await other.query(call(11,'simulate',5,2))).rows[0].result, null)
  await db.query('update dev_admin_users set active=true' + admin)
  assert.equal((await other.query(touch)).rowCount, 1)
  await other.query('reset role')
  await db.query('select pg_temp.enroll(16)')
  await db.query(call(16,'start',1))
  await db.query(`update reminder_rehearsal.dev_permit set valid_until=clock_timestamp()+interval '500 milliseconds'
    where event_id=${id(16)}`)
  await db.query('begin')
  await db.query('select from reminder_rehearsal.dev_permit where event_id=' + id(16) + ' for update')
  const expiring = other.query(call(16,'simulate',2,2))
  await delay(600)
  await db.query('commit')
  assert.equal((await expiring).rows[0].result, null)
  await Promise.all(clients.splice(0).map(client => client.end()))
  ctl('-m','fast','stop')
  start()
  const fresh = await open()
  const view = (await fresh.query(call(11,'view','null'))).rows[0].result
  assert.equal(view.version, 5)
  assert.equal(view.receipts.length, 1)
  assert.equal((await fresh.query(call(11,'simulate',5,24))).rows[0].result, null)
  assert.equal((await fresh.query(call(11,'simulate',2,2))).rows[0].result, null)
  await assert.rejects(fresh.query(publish(11)), e => e.code === '23514')
  console.log('PASS: rehearsal SQL, stale snapshots, concurrent transitions, rollback and PostgreSQL restart')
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
