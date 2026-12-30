import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { manage } from '../dist/cli/manage.js';
import { Store } from '../dist/http/store.js';

const serverPath = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const accept = async () => undefined;
const account = (name, extra = {}, imap = {}) => ({
  name,
  access: 'organize-send',
  imap: { host: 'imap.example.com', user: `${name}@example.com`, password: `secret-${name}`, ...imap },
  smtp: { host: 'smtp.example.com', from: `Someone <${name}@example.com>` },
  ...extra,
});
const known = (name, extra = {}) => account(name, extra, { password: undefined });
const request = (extra = {}) => ({ action: 'save', username: 'bob', password: 'bobs password', active: true, accounts: [account('one')], ...extra });

describe('manage', () => {
  let store;
  let verified;
  const verify = async (imap) => void verified.push(imap.user);
  const save = (extra, check = verify) => manage(store, JSON.parse(JSON.stringify(request(extra))), check);
  const bob = () => store.findUser('bob');
  const connect = (userId = bob().id) => store.issueTokens(store.createGrant(userId, 'client', ['mail:read'], 'https://example.com/mcp'), 60, 60).access;

  beforeEach(async () => {
    store = new Store(':memory:', 'x'.repeat(32));
    verified = [];
    await store.createUser('root', 'administrator');
  });

  test('creates a user with accounts and never returns a password', async () => {
    assert.deepEqual(await save(), { ok: true });
    assert.deepEqual(verified, ['one@example.com']);
    assert.ok(await store.authenticate('bob', 'bobs password'));
    const settings = store.listMailAccounts(bob().id)[0].settings;
    assert.equal(settings.imap.password, 'secret-one');
    assert.deepEqual({ user: settings.smtp.user, password: settings.smtp.password }, { user: 'one@example.com', password: 'secret-one' });

    const list = await manage(store, { action: 'list' });
    assert.deepEqual(list.users.map((u) => [u.username, u.role, u.active]), [['bob', 'user', true], ['root', 'admin', true]]);
    assert.deepEqual(list.users[0].accounts[0], {
      name: 'one',
      access: 'organize-send',
      imap: { host: 'imap.example.com', port: 993, secure: true, user: 'one@example.com' },
      smtp: { host: 'smtp.example.com', port: 465, secure: true, from: 'Someone <one@example.com>', save_to_sent: true },
    });
    assert.doesNotMatch(JSON.stringify(list), /secret-|scrypt|bobs password/);
  });

  test('brings accounts to the named state and keeps passwords that are left out', async () => {
    await save({ accounts: [account('one'), account('two')] });
    verified = [];
    assert.deepEqual(await save({ user: 'bob', password: undefined, accounts: [known('two', { access: 'read' }), account('three')] }), { ok: true });
    assert.deepEqual(verified, ['three@example.com']);
    const stored = store.listMailAccounts(bob().id);
    assert.deepEqual(stored.map((a) => [a.name, a.settings.access, a.settings.imap.password]), [
      ['two', 'read', 'secret-two'],
      ['three', 'organize-send', 'secret-three'],
    ]);
  });

  test('keeps the accounts in the given order; the first one is the default', async () => {
    const names = () => store.listMailAccounts(bob().id).map((a) => a.name);
    await save({ accounts: [account('one'), account('two'), account('three')] });
    await save({ user: 'bob', password: undefined, accounts: [known('three'), account('four'), known('one')] });
    assert.deepEqual(names(), ['three', 'four', 'one']);
    assert.deepEqual((await manage(store, { action: 'list' })).users[0].accounts.map((a) => a.name), names());
    assert.equal(store.accountConfigs(bob().id)[0].name, 'three');

    // Changing an account keeps its place; one added in the web UI comes last.
    const [first, second] = store.listMailAccounts(bob().id);
    store.saveMailAccount(bob().id, second.id, 'renamed', second.settings);
    store.saveMailAccount(bob().id, undefined, 'added', first.settings);
    await manage(store, { action: 'set_senders', user: 'bob', accounts: [{ name: 'one', from: 'new@example.com', senders: [], sender_domains: [] }] });
    assert.deepEqual(names(), ['three', 'renamed', 'one', 'added']);
  });

  test('does not hand a stored password to another mailbox or server', async () => {
    await save();
    const smtp = account('one').smtp;
    for (const change of [
      known('one', { imap: { host: 'evil.example.net', user: 'one@example.com' } }),
      known('one', { imap: { host: 'imap.example.com', user: 'other@example.com' } }),
      known('one', { imap: { host: 'imap.example.com', user: 'one@example.com', port: 143, secure: false } }),
      known('one', { smtp: { ...smtp, host: 'evil.example.net' } }),
      known('one', { smtp: { ...smtp, port: 25, secure: false } }),
    ]) {
      const result = await save({ user: 'bob', password: undefined, accounts: [change] });
      assert.equal(result.error.code, 'account_password_required', JSON.stringify(change));
    }
    await save({ user: 'bob', password: undefined, accounts: [known('one', { smtp: undefined })] });
    assert.equal((await save({ user: 'bob', password: undefined, accounts: [known('one')] })).error.code, 'account_password_required');
  });

  test('keeps a separate SMTP login and the certificate setting of the same servers', async () => {
    await save();
    const [stored] = store.listMailAccounts(bob().id);
    const { imap, smtp } = stored.settings;
    store.saveMailAccount(bob().id, stored.id, 'one', {
      ...stored.settings,
      imap: { ...imap, tlsRejectUnauthorized: false },
      smtp: { ...smtp, user: 'relay', password: 'relay-secret', tlsRejectUnauthorized: false },
    });
    const current = () => store.listMailAccounts(bob().id)[0].settings;
    const login = () => [current().smtp.user, current().smtp.password];

    await save({ user: 'bob', password: undefined, accounts: [known('one', { access: 'read' })] });
    assert.equal(current().access, 'read');
    assert.deepEqual(login(), ['relay', 'relay-secret']);
    assert.deepEqual([current().imap.tlsRejectUnauthorized, current().smtp.tlsRejectUnauthorized], [false, false]);

    // A new IMAP password must not reach the other login either.
    await save({ user: 'bob', password: undefined, accounts: [account('one', {}, { password: 'renewed' })] });
    assert.equal(current().imap.password, 'renewed');
    assert.deepEqual(login(), ['relay', 'relay-secret']);

    // Another server gets neither the stored login nor the relaxed certificate check.
    await save({ user: 'bob', password: undefined, accounts: [account('one', { smtp: { ...account('one').smtp, host: 'smtp.example.net' } })] });
    assert.deepEqual(login(), ['one@example.com', 'secret-one']);
    assert.deepEqual([current().imap.tlsRejectUnauthorized, current().smtp.tlsRejectUnauthorized], [false, true]);

    // Without a separate login, SMTP follows a new IMAP password.
    await save({ user: 'bob', password: undefined, accounts: [account('one', { smtp: { ...account('one').smtp, host: 'smtp.example.net' } }, { password: 'renewed' })] });
    assert.deepEqual(login(), ['one@example.com', 'renewed']);
  });

  test('a deactivated user cannot become an administrator', async () => {
    await save();
    const { id } = bob();
    await manage(store, { action: 'deactivate', users: ['bob'] });
    assert.throws(() => store.setUserRole(id, 'admin'), /deactivated user cannot become/);
    await manage(store, { action: 'activate', users: ['bob'] });
    store.setUserRole(id, 'admin');
    assert.equal(store.countAdmins(), 2);
    store.setUsersActive([id], false);
    assert.equal(bob().active, true);
  });

  test('a user who becomes administrator during the check is not changed', async () => {
    await save();
    const result = await save({ user: 'bob', active: false }, async () => store.setUserRole(bob().id, 'admin'));
    assert.equal(result.ok, false);
    assert.equal(bob().active, true);
    assert.ok(await store.authenticate('bob', 'bobs password'));
  });

  test('saves nothing if one password is refused or cannot be checked', async () => {
    await save();
    const before = JSON.stringify(store.listMailAccounts(bob().id));
    const change = { user: 'bob', username: 'robert', password: 'another password', active: false, accounts: [known('one'), account('two')] };
    const refused = await save(change, async () => { throw Object.assign(new Error('x secret-two'), { authenticationFailed: true }); });
    assert.deepEqual([refused.ok, refused.error.code, refused.error.subject], [false, 'account_password_refused', 'two']);
    const unreachable = await save(change, async () => { throw new Error('ECONNREFUSED secret-two'); });
    assert.deepEqual([unreachable.error.code, unreachable.error.subject], ['account_unreachable', 'two']);
    assert.doesNotMatch(JSON.stringify([refused, unreachable]), /secret-/);
    assert.equal(JSON.stringify(store.listMailAccounts(bob().id)), before);
    assert.ok(await store.authenticate('bob', 'bobs password'));
  });

  test('a failure while writing leaves the previous state', async () => {
    await save({ accounts: [account('one'), account('two')] });
    const original = store.saveMailAccount.bind(store);
    store.saveMailAccount = (...args) => { if (args[2] === 'two') throw new Error('disk full'); return original(...args); };
    const result = await save({ user: 'bob', username: 'robert', accounts: [known('one', { access: 'read' }), known('two')] });
    assert.equal(result.error.code, 'failed');
    assert.equal(store.findUser('robert'), undefined);
    assert.equal(store.listMailAccounts(bob().id)[0].settings.access, 'organize-send');
    assert.ok(await store.authenticate('bob', 'bobs password'));
  });

  test('lists the connected applications of every user without tokens or hashes', async () => {
    await save();
    const connections = async (username = 'bob') => (await manage(store, { action: 'list' })).users.find((u) => u.username === username).connections;
    const grant = (clientId, userId = bob().id) => store.createGrant(userId, clientId, ['mail:read'], 'https://example.com/mcp');
    const at = (id, time) => store.db.prepare('UPDATE grants SET created_at = ? WHERE id = ?').run(time, id);
    assert.deepEqual(await connections(), []);

    store.saveClient({ client_id: 'named', client_name: 'Assistant', client_secret: 'client-secret', redirect_uris: ['https://app.example.com/callback'] });
    store.saveClient({ client_id: 'unnamed', redirect_uris: ['https://app.example.com/callback'] });
    const first = grant('named');
    const tokens = [store.issueTokens(first, 60, 60)];
    const second = grant('unnamed');
    tokens.push(store.issueTokens(second, 60, 60));
    at(first, 1000);
    at(second, 2000);
    store.issueTokens(grant('named'), -60, -60);
    assert.deepEqual(await connections(), [
      { id: second, application: 'unnamed', scopes: ['mail:read'], connected_at: 2000, renewed_at: null },
      { id: first, application: 'Assistant', scopes: ['mail:read'], connected_at: 1000, renewed_at: null },
    ]);

    // The scopes are the effective ones: the legacy write scope and what delete or send imply are spelled out.
    store.db.prepare('UPDATE grants SET scopes = ? WHERE id = ?').run('mail:write', first);
    store.db.prepare('UPDATE grants SET scopes = ? WHERE id = ?').run('mail:send', second);
    assert.deepEqual((await connections()).map((c) => c.scopes), [
      ['mail:read', 'mail:organize', 'mail:send'],
      ['mail:read', 'mail:organize', 'mail:delete'],
    ]);

    // In the same second the higher number comes first.
    at(first, 2000);
    assert.deepEqual((await connections()).map((c) => c.id), [second, first]);

    const before = Math.floor(Date.now() / 1000);
    store.touchGrant(first);
    const renewed = (await connections())[1].renewed_at;
    assert.ok(Number.isInteger(renewed) && renewed >= before);

    const administrators = grant('named', store.findUser('root').id);
    tokens.push(store.issueTokens(administrators, 60, 60));
    await manage(store, { action: 'deactivate', users: ['bob'] });
    assert.deepEqual((await connections()).map((c) => c.id), [second, first]);
    assert.deepEqual((await connections('root')).map((c) => c.id), [administrators]);

    const text = JSON.stringify(await manage(store, { action: 'list' }));
    const hashes = store.db.prepare('SELECT token_hash FROM tokens').all().map((row) => row.token_hash);
    for (const value of [...hashes, ...tokens.flatMap((t) => [t.access, t.refresh]), 'client-secret', 'example.com/callback']) {
      assert.ok(!text.includes(value), value);
    }

    await save({ user: 'bob', password: 'a new password', accounts: [known('one')] });
    assert.deepEqual(await connections(), []);
  });

  test('a new password disconnects this user only, a new name disconnects nobody', async () => {
    await save();
    await save({ username: 'carol' });
    const carol = connect(store.findUser('carol').id);
    const token = connect();
    const session = store.createSession(bob().id);

    await save({ user: 'bob', username: 'bobby', password: undefined, accounts: [known('one')] });
    assert.ok(store.findToken(token, 'access'));
    assert.equal(store.sessionUser(session).username, 'bobby');

    const code = store.createAuthCode({ userId: store.findUser('bobby').id, clientId: 'client' });
    await save({ user: 'bobby', username: 'bobby', password: 'a new password', accounts: [known('one')] });
    assert.equal(store.findToken(token, 'access'), undefined);
    assert.equal(store.sessionUser(session), undefined);
    assert.equal(store.getAuthCode(code), undefined);
    assert.ok(store.findToken(carol, 'access'));
  });

  test('a deactivated user is locked out at once and returns unchanged', async () => {
    await save();
    const token = connect();
    const session = store.createSession(bob().id);
    assert.deepEqual(await manage(store, { action: 'deactivate', users: ['bob'] }), { ok: true });
    assert.equal(store.findToken(token, 'access'), undefined);
    assert.equal(store.sessionUser(session), undefined);
    assert.equal(await store.authenticate('bob', 'bobs password'), undefined);
    await manage(store, { action: 'activate', users: ['bob'] });
    assert.ok(store.findToken(token, 'access'));
    assert.ok(await store.authenticate('bob', 'bobs password'));
  });

  test('deletes several users or none', async () => {
    await save();
    await save({ username: 'carol' });
    const missing = await manage(store, { action: 'delete', users: ['bob', 'nobody'] });
    assert.deepEqual([missing.error.code, missing.error.subject], ['user_not_found', 'nobody']);
    assert.ok(bob());
    assert.deepEqual(await manage(store, { action: 'delete', users: ['bob', 'carol'] }), { ok: true });
    assert.deepEqual(store.listUsers().map((u) => u.username), ['root']);
  });

  test('administrators are out of reach', async () => {
    for (const input of [
      { action: 'deactivate', users: ['root'] },
      { action: 'delete', users: ['ROOT'] },
      { ...request(), user: 'root', username: 'root' },
    ]) assert.equal((await manage(store, input, accept)).error.code, 'user_protected');
    assert.equal((await save({ username: 'Root' })).error.code, 'user_exists');
    assert.ok(await store.authenticate('root', 'administrator'));
  });

  test('refuses incomplete and unknown input', async () => {
    for (const input of [undefined, {}, { action: 'show' }, { action: 'delete', users: [] }, { ...request(), extra: 1 }, { ...request(), accounts: [account('one'), account('one')] }]) {
      assert.equal((await manage(store, input, accept)).error.code, 'invalid_request');
    }
    assert.equal((await save({ password: 'short' })).ok, false);
    assert.equal((await save({ password: undefined })).ok, false);
    assert.equal(bob(), undefined);
    const empty = new Store(':memory:', 'x'.repeat(32));
    assert.equal((await manage(empty, request(), accept)).ok, false);
    assert.equal(empty.countUsers(), 0);
  });

  test('keeps and changes the senders of an account', async () => {
    const senders = ['Shop <shop@example.com>'];
    const smtp = { host: 'smtp.example.com', from: 'one@example.com' };
    const stored = (n = 0) => store.listMailAccounts(bob().id)[n].settings;
    await save({ accounts: [account('one', { smtp: { ...smtp, senders, sender_domains: ['catch.example'] } }), account('two')] });
    const token = connect();
    const listed = (await manage(store, { action: 'list' })).users[0].accounts;
    assert.deepEqual([listed[0].smtp.senders, listed[0].smtp.sender_domains], [senders, ['catch.example']]);
    assert.ok(!('senders' in JSON.parse(JSON.stringify(listed[1].smtp))));

    assert.deepEqual(await save({ user: 'bob', password: undefined, accounts: [known('one', { smtp }), known('two')] }), { ok: true });
    assert.deepEqual([stored().smtp.senders, stored().smtp.senderDomains], [senders, ['catch.example']]);

    // A separate SMTP login and its certificate setting are none of the senders' business.
    const [one] = store.listMailAccounts(bob().id);
    const relay = { user: 'relay', password: 'relay-secret', tlsRejectUnauthorized: false };
    store.saveMailAccount(bob().id, one.id, 'one', { ...one.settings, smtp: { ...one.settings.smtp, ...relay } });
    assert.deepEqual(await save({ user: 'bob', password: undefined, accounts: [known('one', { smtp }), known('two')] }), { ok: true });
    assert.deepEqual([stored().smtp.user, stored().smtp.senders], ['relay', senders]);

    const before = [stored(0), stored(1)];
    const change = (name, extra) => ({ name, from: 'New <new@example.com>', senders: [], sender_domains: ['b.example'], ...extra });
    assert.deepEqual(await manage(store, { action: 'set_senders', user: 'bob', accounts: [change('one'), change('gone')] }), { ok: true });
    assert.deepEqual(stored(0), { ...before[0], smtp: { ...before[0].smtp, from: 'New <new@example.com>', senders: [], senderDomains: ['b.example'] } });
    assert.deepEqual(stored(1), before[1]);
    assert.equal(store.listMailAccounts(bob().id).length, 2);
    assert.ok(store.findToken(token, 'access'));

    const refused = async (request) => (await manage(store, { action: 'set_senders', user: 'bob', accounts: [change('one')], ...request })).error.code;
    assert.equal(await refused({ user: 'root' }), 'user_protected');
    assert.equal(await refused({ user: 'nobody' }), 'user_not_found');
    assert.equal(await refused({ accounts: [change('one', { senders: ['nobody'] })] }), 'invalid_request');
    assert.equal(await refused({ accounts: [change('one', { sender_domains: ['a@b.example'] })] }), 'invalid_request');
    assert.deepEqual(stored(0).smtp.senderDomains, ['b.example']);

    assert.equal(await refused({ accounts: [change('one', { from: 'nobody' })] }), 'invalid_request');

    // Another mailbox or server under the same account name does not inherit the senders.
    await save({ user: 'bob', password: undefined, accounts: [account('one', { smtp }, { host: 'other.example.com' })] });
    assert.equal(stored().smtp.senderDomains, undefined);
    await manage(store, { action: 'set_senders', user: 'bob', accounts: [change('one')] });
    await save({ user: 'bob', password: undefined, accounts: [account('one', { smtp }, { user: 'other@example.com', host: 'other.example.com' })] });
    assert.equal(stored().smtp.senderDomains, undefined);
  });
});

describe('manage command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-imap-manage-'));
  const env = { PATH: process.env.PATH ?? '', MCP_IMAP_DB: join(dir, 'test.db'), MCP_IMAP_SECRET_KEY: randomBytes(32).toString('base64') };
  const run = (input, args = []) => spawnSync(process.execPath, [serverPath, 'manage', ...args], { env, input, encoding: 'utf8' });

  test('answers on stdout, takes no arguments and does not repeat broken input', () => {
    const list = run('{"action":"list"}');
    assert.deepEqual([list.status, JSON.parse(list.stdout)], [0, { ok: true, users: [] }]);
    const broken = run('{"password":"secret-value"');
    assert.equal(broken.status, 1);
    assert.equal(JSON.parse(broken.stdout).error.code, 'invalid_request');
    assert.doesNotMatch(broken.stdout + broken.stderr, /secret-value/);
    const extra = run('{"action":"list"}', ['list']);
    assert.deepEqual([extra.status, extra.stdout], [1, '']);
  });

  test('checks a mail password against the real server', () => {
    spawnSync(process.execPath, [serverPath, 'user', 'add', 'root'], { env, input: 'administrator\n' });
    const result = run(JSON.stringify(request({ accounts: [account('one', {}, { host: '127.0.0.1', port: 1 })] })));
    assert.equal(JSON.parse(result.stdout).error.code, 'account_unreachable');
  });

  test('a running server follows at once', async () => {
    const port = 39000 + Math.floor(Math.random() * 900);
    const serverEnv = { ...env, MCP_IMAP_PUBLIC_URL: `http://localhost:${port}`, MCP_IMAP_HTTP_PORT: String(port) };
    assert.equal(JSON.parse(run(JSON.stringify(request({ accounts: [] }))).stdout).ok, true);
    const store = new Store(env.MCP_IMAP_DB, env.MCP_IMAP_SECRET_KEY);
    const token = store.issueTokens(store.createGrant(store.findUser('bob').id, 'client', ['mail:read'], `http://localhost:${port}/mcp`), 60, 60).access;
    store.close();
    const proc = spawn(process.execPath, [serverPath, 'serve'], { env: serverEnv, stdio: 'ignore' });
    try {
      const status = async () => (await fetch(`http://localhost:${port}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })).status;
      for (let i = 0; i < 50 && !(await fetch(`http://localhost:${port}/healthz`).catch(() => undefined))?.ok; i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await status(), 200);
      run('{"action":"deactivate","users":["bob"]}');
      assert.equal(await status(), 401);
      run('{"action":"activate","users":["bob"]}');
      assert.equal(await status(), 200);
    } finally {
      proc.kill();
    }
  });

  test('accounts of an earlier version keep their order', () => {
    const path = join(dir, 'unordered.db');
    const store = new Store(path, 'x'.repeat(32));
    store.db.exec("INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'old', 'x', 1)");
    const { imap } = account('one');
    for (const name of ['two', 'one']) store.saveMailAccount(1, undefined, name, { access: 'read', imap });
    store.db.exec('ALTER TABLE mail_accounts DROP COLUMN position');
    store.close();

    const updated = new Store(path, 'x'.repeat(32));
    updated.saveMailAccount(1, undefined, 'new', { access: 'read', imap });
    assert.deepEqual(updated.listMailAccounts(1).map((a) => a.name), ['two', 'one', 'new']);
    updated.close();
  });

  test('connections of an earlier version survive, and no id is given twice', () => {
    const path = join(dir, 'grants.db');
    const store = new Store(path);
    store.db.exec("INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'old', 'x', 1)");
    store.db.exec(`
      DROP TABLE grants;
      CREATE TABLE grants (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL,
        scopes TEXT NOT NULL,
        resource TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
    `);
    const connect = (s) => {
      const id = s.createGrant(1, 'app', ['mail:read', 'mail:send'], 'https://example.com/mcp');
      return { id, ...s.issueTokens(id, 60, 60) };
    };
    connect(store);
    const last = connect(store);
    store.touchGrant(last.id);
    const before = store.listGrants(1);
    store.close();

    // The second start finds nothing left to do.
    new Store(path).close();
    const updated = new Store(path);
    assert.equal(before.length, 2);
    assert.deepEqual(updated.listGrants(1), before);
    assert.equal(updated.findToken(last.access, 'access').grant.id, last.id);
    assert.equal(updated.findToken(last.refresh, 'refresh').grant.id, last.id);
    assert.deepEqual(updated.db.prepare('PRAGMA foreign_key_check').all(), []);

    // Removing a connection still ends its tokens, and its id stays unused.
    updated.deleteGrant(1, last.id);
    assert.equal(updated.findToken(last.access, 'access'), undefined);
    assert.equal(updated.db.prepare('SELECT COUNT(*) AS n FROM tokens WHERE grant_id = ?').get(last.id).n, 0);
    assert.equal(connect(updated).id, last.id + 1);
    updated.deleteGrantsOfUser(1);
    assert.equal(connect(updated).id, last.id + 2);
    updated.close();
  });

  test('a start waits for another process that is updating or creating the same database', async () => {
    const storeUrl = new URL('../dist/http/store.js', import.meta.url).href;
    const script = `const { Store } = await import(${JSON.stringify(storeUrl)}); console.log('ready'); new Store(process.argv[1]).close();`;
    // Starts a process, lets it run into the lock and then commits.
    const startDuring = async (path, other) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script, path]);
      let errors = '';
      child.stderr.on('data', (data) => (errors += data));
      const closed = new Promise((resolve) => child.on('close', resolve));
      await Promise.race([new Promise((resolve) => child.stdout.once('data', resolve)), closed]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      other.exec('COMMIT');
      other.close();
      assert.equal(await closed, 0, errors);
    };

    const updating = join(dir, 'updating.db');
    const store = new Store(updating);
    store.db.exec('ALTER TABLE mail_accounts DROP COLUMN position');
    store.close();
    const updater = new DatabaseSync(updating);
    updater.exec('BEGIN IMMEDIATE; ALTER TABLE mail_accounts ADD COLUMN position INTEGER NOT NULL DEFAULT 0');

    const creating = join(dir, 'creating.db');
    const creator = new DatabaseSync(creating);
    creator.exec('BEGIN IMMEDIATE; CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

    await Promise.all([startDuring(updating, updater), startDuring(creating, creator)]);
  });

  test('users of an earlier version stay active', () => {
    const path = join(dir, 'old.db');
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL); INSERT INTO users VALUES (1, 'old', 'x', 1)");
    old.close();
    const store = new Store(path);
    assert.equal(store.findUser('old').active, true);
    store.close();
  });
});
