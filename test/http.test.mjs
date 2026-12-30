// End-to-end test of the HTTP server: OAuth (DCR + PKCE + login + consent), Streamable HTTP and the web backend.
// The OAuth/web part always runs; MCP tool calls against a mailbox need IMAP_TEST_HOST (see integration.test.mjs).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import nodemailer from 'nodemailer';
import { manage } from '../dist/cli/manage.js';
import { verifyDownloadToken } from '../dist/http/download.js';
import { Store } from '../dist/http/store.js';
import { makePdf } from './fixtures.mjs';

const imapHost = process.env.IMAP_TEST_HOST;
const imapPort = process.env.IMAP_TEST_PORT ?? '3143';
const smtpPort = process.env.SMTP_TEST_PORT ?? '3025';
const serverPath = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const port = 38000 + Math.floor(Math.random() * 1000);
const base = `http://localhost:${port}`;
const redirectUri = 'http://localhost:9/callback';
const dataDir = mkdtempSync(join(tmpdir(), 'mcp-imap-http-'));
const env = {
  PATH: process.env.PATH ?? '',
  MCP_IMAP_DB: join(dataDir, 'test.db'),
  MCP_IMAP_SECRET_KEY: randomBytes(32).toString('base64'),
  MCP_IMAP_PUBLIC_URL: base,
  MCP_IMAP_HTTP_PORT: String(port),
};
const mailUser = `http-${Date.now()}@example.com`;
const PASSWORD = 'correct horse battery';

/** Minimal browser: cookie jar + manual redirects. */
class Browser {
  cookies = new Map();
  base;
  constructor(baseUrl = base) {
    this.base = baseUrl;
  }
  async request(path, { method = 'GET', form } = {}) {
    const headers = { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
    let body;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(new URL(path, this.base), { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      this.cookies.set(pair.slice(0, idx), pair.slice(idx + 1));
    }
    return res;
  }
  csrf() {
    return decodeURIComponent(this.cookies.get('mcpimap_csrf') ?? '');
  }
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function registerClient() {
  const res = await fetch(`${base}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Test Client',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

async function token(params) {
  const res = await fetch(`${base}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: await res.json() };
}

/** Runs the full authorization code flow in the browser and returns the token response. */
async function authorize(browser, client, scopes) {
  const { verifier, challenge } = pkce();
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${base}/mcp`,
  });
  let res = await browser.request(`/authorize?${query}`);
  assert.equal(res.status, 302);
  const consentPath = res.headers.get('location');
  assert.match(consentPath, /^\/oauth\/consent\?request=/);

  res = await browser.request(consentPath);
  assert.equal(res.status, 200, 'browser must be logged in');
  const html = await res.text();
  assert.match(html, /Test Client/);
  const requestId = new URL(consentPath, base).searchParams.get('request');

  const form = new URLSearchParams({ csrf: browser.csrf(), request: requestId, action: 'approve' });
  for (const s of scopes) form.append('scope', s);
  res = await browser.request('/oauth/consent', { method: 'POST', form });
  assert.equal(res.status, 303);
  const callback = new URL(res.headers.get('location'));
  assert.equal(callback.origin + callback.pathname, redirectUri);
  assert.equal(callback.searchParams.get('state'), 'xyz');
  const code = callback.searchParams.get('code');
  assert.ok(code);

  const result = await token({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    client_id: client.client_id,
    redirect_uri: redirectUri,
    resource: `${base}/mcp`,
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  // A code can only be used once.
  const replay = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id });
  assert.equal(replay.status, 400);
  return result.body;
}

async function mcpClient(accessToken) {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const client = new Client({ name: 'http-test', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

describe('http server', () => {
  let proc;
  const browser = new Browser();
  let client;

  before(async () => {
    execFileSync(process.execPath, [serverPath, 'user', 'add', 'alice'], { env, input: `${PASSWORD}\n`, stdio: 'pipe' });
    proc = spawn(process.execPath, [serverPath, 'serve', '--read-write'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let log = '';
    proc.stderr.on('data', (d) => (log += d));
    for (let i = 0; i < 50; i++) {
      try {
        if ((await fetch(`${base}/healthz`)).ok) return;
      } catch {
        // not up yet
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`server did not start: ${log}`);
  });
  after(() => proc?.kill());

  test('rejects unauthenticated MCP requests with resource metadata hint', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate'), /resource_metadata="http:\/\/localhost:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);
  });

  test('publishes OAuth metadata', async () => {
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(prm.resource, `${base}/mcp`);
    assert.deepEqual(prm.authorization_servers, [`${base}/`]);
    const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.equal(as.registration_endpoint, `${base}/register`);
    assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(as.scopes_supported, ['mail:read', 'mail:organize', 'mail:delete', 'mail:send']);
  });

  test('login rejects wrong password and missing CSRF token', async () => {
    await browser.request('/login');
    let res = await browser.request('/login', { method: 'POST', form: { csrf: browser.csrf(), username: 'alice', password: 'wrong-password' } });
    assert.equal(res.status, 401);
    res = await browser.request('/login', { method: 'POST', form: { username: 'alice', password: PASSWORD } });
    assert.equal(res.status, 403);
  });

  test('consent redirects to login, then user logs in and adds a mail account', async () => {
    client = await registerClient();
    const { challenge } = pkce();
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    let res = await browser.request(`/authorize?${query}`);
    res = await browser.request(res.headers.get('location'));
    assert.equal(res.status, 303);
    const loginUrl = new URL(res.headers.get('location'), base);
    assert.equal(loginUrl.pathname, '/login');

    const loginHtml = await (await browser.request(loginUrl.pathname + loginUrl.search)).text();
    assert.match(loginHtml, new RegExp(`<code>localhost:${port}</code>`), 'login page shows the server');
    assert.match(loginHtml, /connect <strong>Test Client<\/strong>/, 'login page shows the requesting app');
    res = await browser.request('/login', {
      method: 'POST',
      form: { csrf: browser.csrf(), username: 'alice', password: PASSWORD, next: loginUrl.searchParams.get('next') },
    });
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location'), /^\/oauth\/consent/);

    res = await browser.request('/account/mail', {
      method: 'POST',
      form: {
        csrf: browser.csrf(),
        name: 'test',
        imap_host: imapHost ?? 'imap.invalid',
        imap_port: imapPort,
        imap_user: mailUser,
        imap_password: 'secret',
        smtp_host: imapHost ?? 'smtp.invalid',
        smtp_port: smtpPort,
        smtp_save_to_sent: '1',
        access: 'full',
      },
    });
    assert.equal(res.status, 303);
    const page = await (await browser.request('/account')).text();
    assert.match(page, new RegExp(mailUser.replace(/[.]/g, '\\.')));
    assert.doesNotMatch(page, /secret/, 'passwords must never be rendered');
  });

  test('scopes control the exposed tools: read, organize, organize+send, full', async () => {
    const readTokens = await authorize(browser, client, []);
    assert.equal(readTokens.scope, 'mail:read');
    const readClient = await mcpClient(readTokens.access_token);
    const readTools = (await readClient.listTools()).tools.map((t) => t.name);
    assert.ok(readTools.includes('list_messages'));
    assert.ok(!readTools.includes('move_messages'));
    // The application is told that its connection makes it read-only, not the server, and where to change that.
    const reason = /server itself allows changes, but this application \("Test Client"\) was connected with the permission to read only/;
    assert.match(readClient.getInstructions(), /READ-ONLY mode/);
    assert.match(readClient.getInstructions(), reason);
    assert.ok(readClient.getInstructions().includes(`"Connected applications" at ${base}/account`));
    const readAccounts = JSON.parse((await readClient.callTool({ name: 'list_accounts', arguments: {} })).content[0].text);
    assert.equal(readAccounts.mode, 'read-only');
    assert.match(readAccounts.modeReason, reason);
    assert.match((await readClient.callTool({ name: 'get_skill', arguments: {} })).structuredContent.skill, reason);
    await readClient.close();

    const toolsFor = async (scopes) => {
      const tokens = await authorize(browser, client, scopes);
      const mcp = await mcpClient(tokens.access_token);
      const names = (await mcp.listTools()).tools.map((t) => t.name);
      assert.doesNotMatch(mcp.getInstructions(), /READ-ONLY|connected with the permission/);
      const listed = JSON.parse((await mcp.callTool({ name: 'list_accounts', arguments: {} })).content[0].text);
      assert.deepEqual([listed.mode, listed.modeReason], ['read-write', undefined]);
      await mcp.close();
      return { scope: tokens.scope, names };
    };

    // Organize without delete and without send
    const organize = await toolsFor(['mail:organize']);
    assert.equal(organize.scope, 'mail:read mail:organize');
    assert.ok(organize.names.includes('move_messages') && organize.names.includes('save_draft'));
    assert.ok(!organize.names.includes('delete_messages') && !organize.names.includes('delete_mailbox'));
    assert.ok(!organize.names.includes('send_email'));

    // Organize with send, still no delete
    const organizeSend = await toolsFor(['mail:organize', 'mail:send']);
    assert.equal(organizeSend.scope, 'mail:read mail:organize mail:send');
    assert.ok(organizeSend.names.includes('send_email') && !organizeSend.names.includes('delete_messages'));

    // Send or delete imply organize
    assert.equal((await toolsFor(['mail:send'])).scope, 'mail:read mail:organize mail:send');

    // Full access
    const full = await toolsFor(['mail:organize', 'mail:delete', 'mail:send']);
    assert.equal(full.scope, 'mail:read mail:organize mail:delete mail:send');
    assert.ok(full.names.includes('delete_messages') && full.names.includes('send_email'));

    // Legacy scope from v0.2.0 maps to organize + delete
    assert.equal((await toolsFor(['mail:write'])).scope, 'mail:read mail:organize mail:delete');
  });

  test('the mail account permission level caps what a fully authorized app can do', async () => {
    const page = await (await browser.request('/account')).text();
    const id = /\/account\/mail\/(\d+)\/test/.exec(page)[1];
    assert.match(page, /Full access/);
    const save = (access) =>
      browser.request(`/account/mail/${id}`, {
        method: 'POST',
        form: {
          csrf: browser.csrf(),
          name: 'test',
          imap_host: imapHost ?? 'imap.invalid',
          imap_port: imapPort,
          imap_user: mailUser,
          smtp_host: imapHost ?? 'smtp.invalid',
          smtp_port: smtpPort,
          smtp_save_to_sent: '1',
          access,
        },
      });
    const toolsWithFullGrant = async () => {
      const tokens = await authorize(browser, client, ['mail:organize', 'mail:delete', 'mail:send']);
      const mcp = await mcpClient(tokens.access_token);
      const names = (await mcp.listTools()).tools.map((t) => t.name);
      const accounts = JSON.parse((await mcp.callTool({ name: 'list_accounts', arguments: {} })).content[0].text).accounts;
      await mcp.close();
      return { names, account: accounts[0] };
    };

    assert.equal((await save('organize')).status, 303);
    let result = await toolsWithFullGrant();
    assert.equal(result.account.access, 'organize');
    assert.ok(result.names.includes('move_messages'));
    assert.ok(!result.names.includes('delete_messages') && !result.names.includes('send_email'));

    assert.equal((await save('organize-send')).status, 303);
    result = await toolsWithFullGrant();
    assert.ok(result.names.includes('send_email') && !result.names.includes('delete_messages'));

    assert.equal((await save('read')).status, 303);
    result = await toolsWithFullGrant();
    assert.ok(!result.names.includes('move_messages') && result.names.includes('list_messages'));

    assert.equal((await save('full')).status, 303);
    result = await toolsWithFullGrant();
    assert.ok(result.names.includes('delete_messages'));
  });

  test('works with a real mailbox', { skip: !imapHost && 'IMAP_TEST_HOST not set' }, async () => {
    const transport = nodemailer.createTransport({ host: imapHost, port: Number(smtpPort), secure: false, ignoreTLS: true });
    await transport.sendMail({ from: 'dave@example.com', to: mailUser, subject: 'Via HTTP', text: 'Hello over HTTPS stream' });
    transport.close();
    await new Promise((r) => setTimeout(r, 300));

    const tokens = await authorize(browser, client, ['mail:organize']);
    const mcp = await mcpClient(tokens.access_token);
    const result = await mcp.callTool({ name: 'list_messages', arguments: {} });
    assert.ok(!result.isError, result.content[0].text);
    const list = JSON.parse(result.content[0].text);
    assert.equal(list.messages[0].subject, 'Via HTTP');
    const flagged = await mcp.callTool({ name: 'update_flags', arguments: { uids: [list.messages[0].uid], add: ['flagged'] } });
    assert.ok(!flagged.isError, flagged.content[0].text);
    await mcp.close();
  });

  test('attachments: text over HTTP and signed download links', { skip: !imapHost && 'IMAP_TEST_HOST not set' }, async () => {
    const pdf = makePdf([{ lines: ['Rechnung', 'Rechnungsadresse: unikin GmbH, Musterstraße 1'] }]);
    const transport = nodemailer.createTransport({ host: imapHost, port: Number(smtpPort), secure: false, ignoreTLS: true });
    await transport.sendMail({
      from: 'hotel@example.com',
      to: mailUser,
      subject: 'Rechnung via HTTP',
      text: 'Anbei',
      attachments: [
        { filename: 'Rechnung März.pdf', content: pdf },
        { filename: 'evil.html', content: '<script>alert(1)</script>', contentType: 'text/html' },
      ],
    });
    transport.close();
    await new Promise((r) => setTimeout(r, 300));

    const tokens = await authorize(browser, client, ['mail:organize']);
    const mcp = await mcpClient(tokens.access_token);
    const call = async (name, args) => {
      const result = await mcp.callTool({ name, arguments: args });
      assert.ok(!result.isError, result.content[0].text);
      return result.structuredContent;
    };
    const { messages } = JSON.parse((await mcp.callTool({ name: 'search_messages', arguments: { subject: 'Rechnung via HTTP' } })).content[0].text);
    const msg = await call('get_message', { uid: messages[0].uid });
    const [att, html] = msg.attachments;
    assert.ok(msg.downloadExpiresAt);
    assert.ok(att.downloadUrl.startsWith(`${base}/attachments/`));
    assert.ok(att.downloadUrl.endsWith('/Rechnung%20M%C3%A4rz.pdf'));

    const text = await call('get_attachment', { uid: msg.uid, part: att.part });
    assert.match(text.text, /unikin GmbH/);
    assert.ok(text.downloadUrl);

    const link = await call('get_attachment', { uid: msg.uid, part: att.part, format: 'link' });
    assert.equal(link.sha256, createHash('sha256').update(pdf).digest('hex'));
    assert.ok(link.downloadUrl.startsWith(`${base}/attachments/`));
    const skill = await call('get_skill', {});
    assert.match(skill.skill, /`format: "link"` returns `downloadUrl` and `sha256`/);
    assert.match(skill.skill, /Only if the tool has no URL parameter/);

    // The link works without the OAuth token (e.g. from a code sandbox) and returns the original bytes.
    const res = await fetch(att.downloadUrl);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    assert.match(res.headers.get('content-disposition'), /filename\*=UTF-8''Rechnung%20M%C3%A4rz\.pdf/);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(pdf));

    const htmlRes = await fetch(html.downloadUrl);
    assert.match(htmlRes.headers.get('content-security-policy'), /sandbox/);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');

    const token = new URL(att.downloadUrl).pathname.split('/')[2];
    const [body, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), p: '1' })).toString('base64url');
    assert.equal((await fetch(`${base}/attachments/${forged}.${mac}`)).status, 404, 'tampered tokens are rejected');
    assert.equal((await fetch(`${base}/attachments/garbage`)).status, 404);
    assert.ok(verifyDownloadToken(token, env.MCP_IMAP_SECRET_KEY));
    assert.equal(verifyDownloadToken(token, env.MCP_IMAP_SECRET_KEY, Date.now() + 3600_000), undefined, 'links expire');
    assert.equal(verifyDownloadToken(token, 'another secret of at least thirty-two chars'), undefined);

    const log = JSON.parse((await mcp.callTool({ name: 'list_messages', arguments: { mailbox: 'MCP Log', limit: 50 } })).content[0].text);
    assert.ok(log.messages.some((m) => m.subject === '[mcp-imap] Downloaded attachment Rechnung März.pdf via download link'));
    await mcp.close();
  });

  test('refresh tokens rotate and revoking access invalidates tokens', async () => {
    const tokens = await authorize(browser, client, []);
    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id });
    assert.equal(refreshed.status, 200);
    assert.notEqual(refreshed.body.access_token, tokens.access_token);
    const reuse = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id });
    assert.equal(reuse.status, 400, 'used refresh token must be rejected');

    const html = await (await browser.request('/account')).text();
    const grantIds = [...html.matchAll(/\/account\/grants\/(\d+)\/revoke/g)].map((m) => m[1]);
    assert.ok(grantIds.length > 0);
    for (const id of grantIds) {
      const res = await browser.request(`/account/grants/${id}/revoke`, { method: 'POST', form: { csrf: browser.csrf() } });
      assert.equal(res.status, 303);
    }
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${refreshed.body.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(res.status, 401);
  });

  test('denying consent redirects with access_denied', async () => {
    const { challenge } = pkce();
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 's1',
    });
    const res1 = await browser.request(`/authorize?${query}`);
    const requestId = new URL(res1.headers.get('location'), base).searchParams.get('request');
    const res = await browser.request('/oauth/consent', { method: 'POST', form: { csrf: browser.csrf(), request: requestId, action: 'deny' } });
    const location = new URL(res.headers.get('location'));
    assert.equal(location.searchParams.get('error'), 'access_denied');
    assert.equal(location.searchParams.get('state'), 's1');
  });

  test('an application that connects again is offered the permissions of its newest connection', async () => {
    const consent = async (app, requested) => {
      const query = new URLSearchParams({
        response_type: 'code',
        client_id: app.client_id,
        redirect_uri: redirectUri,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      });
      if (requested) query.set('scope', requested);
      const html = await (await browser.request((await browser.request(`/authorize?${query}`)).headers.get('location'))).text();
      return {
        ticked: [...html.matchAll(/type="checkbox" name="scope" value="([^"]+)" checked/g)].map((m) => m[1]),
        told: /was connected before/.test(html),
      };
    };
    const revokeAll = async () => {
      const html = await (await browser.request('/account')).text();
      for (const [, id] of html.matchAll(/\/account\/grants\/(\d+)\/revoke/g)) {
        await browser.request(`/account/grants/${id}/revoke`, { method: 'POST', form: { csrf: browser.csrf() } });
      }
    };
    const app = await registerClient();
    const other = await registerClient();

    assert.deepEqual(await consent(app), { ticked: ['mail:read'], told: false });
    await authorize(browser, app, ['mail:organize', 'mail:send']);
    assert.deepEqual(await consent(app), { ticked: ['mail:read', 'mail:organize', 'mail:send'], told: true });
    // What the application asks for is ticked as before.
    assert.deepEqual((await consent(app, 'mail:delete')).ticked, ['mail:read', 'mail:organize', 'mail:delete', 'mail:send']);
    // Another application gets nothing from it, and nothing is granted without the form.
    assert.deepEqual(await consent(other), { ticked: ['mail:read'], told: false });
    assert.equal((await authorize(browser, app, [])).scope, 'mail:read');

    // The newest connection decides, here the one with reading only.
    assert.deepEqual(await consent(app), { ticked: ['mail:read'], told: true });
    await authorize(browser, app, ['mail:organize']);
    assert.deepEqual((await consent(app)).ticked, ['mail:read', 'mail:organize']);

    await revokeAll();
    assert.deepEqual(await consent(app), { ticked: ['mail:read'], told: false });
  });

  test('web UI language follows MCP_IMAP_LANG and Accept-Language', async () => {
    const { DICTS, resolveLocale, translateError, translator } = await import('../dist/http/i18n.js');

    // Unit level: locale resolution and error translation.
    assert.equal(resolveLocale('auto', 'fr-CA,fr;q=0.9,en;q=0.5'), 'fr');
    assert.equal(resolveLocale('auto', 'de-DE,de;q=0.9'), 'en');
    assert.equal(resolveLocale('auto', undefined), 'en');
    assert.equal(resolveLocale('fr', 'de-DE'), 'fr');
    assert.equal(resolveLocale('en', 'fr-FR'), 'en');
    // The user's choice (account page) wins over the server setting and the browser.
    assert.equal(resolveLocale('auto', 'de-DE', 'fr'), 'fr');
    assert.equal(resolveLocale('fr', 'en-US,en;q=0.9', 'en'), 'en');
    assert.equal(resolveLocale('en', 'fr-FR', ''), 'en', 'empty user preference falls through');
    // Accept-Language quality weights: q=0 is explicitly unacceptable, higher q wins.
    assert.equal(resolveLocale('auto', 'fr;q=0,en;q=1'), 'en', 'q=0 language must not be picked');
    assert.equal(resolveLocale('auto', 'fr;q=0.1,en;q=0.9'), 'en', 'higher weight wins');
    assert.equal(resolveLocale('auto', 'de;q=0.9,fr;q=0.8,en;q=0.3'), 'fr', 'best supported language wins');
    const t = translator('fr');
    assert.equal(t.locale, 'fr');
    assert.equal(t('notice.accountAdded', { name: 'default' }), 'Compte « default » ajouté.');
    // Interpolation values are inserted literally, without replacement-pattern interpretation.
    assert.equal(t('notice.accountAdded', { name: 'Budget $$' }), 'Compte « Budget $$ » ajouté.');
    assert.equal(t('notice.accountAdded', { name: 'a$&b' }), 'Compte « a$&b » ajouté.');
    assert.equal(translateError('Invalid account name.', t), 'Nom de compte invalide.');
    assert.equal(translateError('IMAP host, username and password are required.', t), 'Serveur IMAP, identifiant et mot de passe requis.');
    assert.equal(translateError('connection refused', t), 'connection refused', 'unknown errors pass through unchanged');

    // Unsupported values are reported at startup; both dictionaries have the same keys.
    const { loadHttpConfig } = await import('../dist/http/config.js');
    const lang = (value) => loadHttpConfig({}, { MCP_IMAP_SECRET_KEY: 'x'.repeat(32), MCP_IMAP_LANG: value }).lang;
    assert.equal(lang(undefined), 'auto');
    assert.equal(lang(' FR '), 'fr');
    assert.throws(() => lang('de'), /Invalid MCP_IMAP_LANG: de \(allowed: auto, en, fr\)/);
    assert.deepEqual(Object.keys(DICTS.fr).sort(), Object.keys(DICTS.en).sort());

    // Integration level: the default server (no MCP_IMAP_LANG) picks the browser language.
    const enHtml = await (await fetch(`${base}/login`)).text();
    assert.match(enHtml, /<html lang="en">/);
    assert.match(enHtml, /Sign in to mcp-imap/);
    const frHtml = await (await fetch(`${base}/login`, { headers: { 'accept-language': 'fr-FR,fr;q=0.9' } })).text();
    assert.match(frHtml, /<html lang="fr">/);
    assert.match(frHtml, /Connexion à mcp-imap/);

    // Integration level: a logged-in user forces a language from the account page.
    await browser.request('/account/lang', { method: 'POST', form: { csrf: browser.csrf(), lang: 'fr' } });
    const accountFr = await (await browser.request('/account')).text();
    assert.match(accountFr, /<html lang="fr">/);
    assert.match(accountFr, /Votre serveur MCP/);
    // Markup in translations is rendered, not shown as text.
    const literalTags = /&lt;\/?(a|code|em|span|strong)\b/;
    assert.doesNotMatch(accountFr, literalTags);
    assert.match(accountFr, /chaque <strong>compte mail<\/strong>/);
    // Errors thrown by the consent route are translated as well.
    const expired = await browser.request('/oauth/consent', { method: 'POST', form: { csrf: browser.csrf(), request: 'unknown' } });
    assert.equal(expired.status, 400);
    assert.match(await expired.text(), /Demande d’autorisation expirée/);
    // ... and back to automatic.
    await browser.request('/account/lang', { method: 'POST', form: { csrf: browser.csrf(), lang: '' } });
    const accountEn = await (await browser.request('/account')).text();
    assert.match(accountEn, /<html lang="en">/);
    assert.match(accountEn, /Your MCP server/);
    assert.doesNotMatch(accountEn, literalTags);
  });
});

describe('http server first-run setup and administration', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'mcp-imap-setup-'));
  const { MCP_IMAP_ALLOW_REGISTRATION: _unused, ...baseEnv } = env;
  const servers = [];

  /** Starts a server with its own database; `code()` returns the latest setup code from its log. */
  async function start(db, extra = {}) {
    const port = 39500 + servers.length + Math.floor(Math.random() * 40) * 10;
    const url = `http://localhost:${port}`;
    const serverEnv = { ...baseEnv, MCP_IMAP_DB: join(dataDir, db), MCP_IMAP_PUBLIC_URL: url, MCP_IMAP_HTTP_PORT: String(port), ...extra };
    const proc = spawn(process.execPath, [serverPath, 'serve', '--read-write'], { env: serverEnv, stdio: ['ignore', 'ignore', 'pipe'] });
    let log = '';
    proc.stderr.on('data', (d) => (log += d));
    const server = {
      url,
      codes: () => [...log.matchAll(/Setup code: (\S+)/g)].map((m) => m[1]),
      cli: (...args) => execFileSync(process.execPath, [serverPath, 'user', ...args], { env: serverEnv, input: `${PASSWORD}\n`, stdio: ['pipe', 'pipe', 'ignore'] }).toString(),
      stop: () => new Promise((resolve) => (proc.exitCode === null ? proc.once('exit', resolve) && proc.kill() : resolve())),
    };
    servers.push(server);
    for (let i = 0; i < 50; i++) {
      try {
        if ((await fetch(`${url}/healthz`)).ok) return server;
      } catch {
        // not up yet
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`server did not start: ${log}`);
  }
  after(() => Promise.all(servers.map((s) => s.stop())));

  const post = (browser, path, form) => browser.request(path, { method: 'POST', form: { csrf: browser.csrf(), ...form } });
  const setupForm = (username, code) => ({ next: '/account', username, code, password: PASSWORD, password2: PASSWORD });
  async function login(server, username, password = PASSWORD) {
    const browser = new Browser(server.url);
    await browser.request('/login');
    const res = await post(browser, '/login', { username, password });
    return { browser, status: res.status };
  }

  let main;
  let root;

  test('store: the first user ever created becomes the administrator, later ones do not', async () => {
    const store = new Store(':memory:');
    assert.equal((await store.createUser('first', 'longenoughpassword')).role, 'admin');
    assert.equal((await store.createUser('second', 'longenoughpassword')).role, 'user');
    store.close();
  });

  test('setup page needs the code from the server log', async () => {
    main = await start('main.db');
    root = new Browser(main.url);
    let res = await root.request('/');
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/setup');
    res = await root.request('/setup');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Create the administrator account/);
    const [code] = main.codes();
    assert.ok(code, 'no setup code in the server log');
    assert.ok(!html.includes(code), 'the setup page must not reveal the code');

    for (const wrong of ['', 'x', `${code}x`]) {
      res = await post(root, '/setup', setupForm('intruder', wrong));
      assert.equal(res.status, 403);
      assert.match(await res.text(), /The setup code is wrong/);
    }
    assert.equal(main.cli('list'), '');

    res = await post(root, '/setup', setupForm('root', code));
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location'), /^\/account\?notice=/);
    assert.match(main.cli('list'), /^root\tadmin\t/);

    // Once a user exists, the setup page is closed, even with the right code.
    res = await root.request('/setup');
    assert.equal(res.headers.get('location'), '/login');
    res = await post(root, '/setup', setupForm('late', code));
    assert.equal(res.headers.get('location'), '/login');
    assert.equal(main.codes().length, 1);
  });

  test('admin area: create a user, protect the last administrator', async () => {
    let res = await post(root, '/admin/users', { username: 'bob', password: PASSWORD });
    assert.equal(res.status, 303);
    assert.match(main.cli('list'), /^bob\tuser\t/m);
    res = await post(root, '/admin/users', { username: 'bob', password: PASSWORD });
    assert.equal(res.status, 400);
    assert.match(await res.text(), /already exists/);

    const page = await (await root.request('/admin')).text();
    const id = page.match(/\/admin\/users\/(\d+)\/role" class="inline"><input type="hidden" name="csrf"[^>]*><input type="hidden" name="role" value="user"/)?.[1];
    assert.ok(id, 'own role form not found on the admin page');
    res = await post(root, `/admin/users/${id}/role`, { role: 'user' });
    assert.equal(res.status, 400);
    assert.match(await res.text(), /last administrator cannot be demoted/);
    res = await post(root, `/admin/users/${id}/delete`, {});
    assert.equal(res.status, 400);
    res = await post(root, '/admin/users/999/delete', {});
    assert.equal(res.status, 400);
  });

  test('admin area: open and close self-registration', async () => {
    let res = await root.request('/signup');
    assert.equal(res.status, 303);
    await post(root, '/admin/registration', { enabled: '1' });
    const visitor = new Browser(main.url);
    res = await visitor.request('/signup');
    assert.equal(res.status, 200);
    // The signup form must submit to the renamed endpoint, not the OAuth /register.
    assert.match(await res.text(), /action="\/signup"/);
    res = await post(visitor, '/signup', { next: '/account', username: 'carol', password: PASSWORD, password2: PASSWORD });
    assert.equal(res.status, 303);
    assert.match(main.cli('list'), /^carol\tuser\t/m);
    await post(root, '/admin/registration', { enabled: '0' });
    res = await new Browser(main.url).request('/signup');
    assert.equal(res.status, 303);
  });

  test('non-admins get 403 on all admin routes', async () => {
    const { browser: bob } = await login(main, 'bob');
    assert.equal((await bob.request('/admin')).status, 403);
    for (const path of ['/admin/registration', '/admin/users', '/admin/users/2/role', '/admin/users/1/delete', '/admin/password']) {
      assert.equal((await post(bob, path, { role: 'admin', user_id: '1', enabled: '1' })).status, 403, path);
    }
    // Administrators need a valid form token as well.
    assert.equal((await root.request('/admin/registration', { method: 'POST', form: { csrf: 'x', enabled: '1' } })).status, 403);
  });

  test('password reset signs the user out and disconnects applications on request', async () => {
    const store = new Store(join(dataDir, 'main.db'));
    try {
      const bob = store.findUser('bob');
      for (const { id } of [bob, store.findUser('carol')]) {
        const grant = store.db
          .prepare("INSERT INTO grants (user_id, client_id, scopes, resource, created_at) VALUES (?, 'app', 'mail:read', '', 0)")
          .run(id);
        store.db
          .prepare("INSERT INTO tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, 'refresh', 9999999999)")
          .run(`token-${id}`, grant.lastInsertRowid);
        store.createAuthCode({ userId: id });
      }
      const pendingCodes = () => store.db.prepare('SELECT data FROM auth_codes').all().map((row) => JSON.parse(row.data).userId);
      const grants = (name) => store.listGrants(store.findUser(name).id).length;
      const { browser: session } = await login(main, 'bob');
      const reset = (password, extra) => post(root, '/admin/password', { user_id: String(bob.id), password, ...extra });

      assert.equal((await reset('new password one')).status, 303);
      assert.equal((await session.request('/account')).status, 303, 'old session must be signed out');
      assert.equal((await login(main, 'bob')).status, 401);
      assert.equal((await login(main, 'bob', 'new password one')).status, 303);
      assert.equal(grants('bob'), 1);

      assert.equal((await reset('new password two', { revoke: '1' })).status, 303);
      assert.equal(grants('bob'), 0);
      assert.equal(grants('carol'), 1, 'other users keep their applications');
      assert.deepEqual(pendingCodes(), [store.findUser('carol').id]);
    } finally {
      store.close();
    }
  });

  test('admin area and setup page are translated', async () => {
    await post(root, '/account/lang', { lang: 'fr' });
    const html = await (await root.request('/admin')).text();
    assert.match(html, /<html lang="fr">/);
    assert.match(html, /Inscription libre/);
    assert.doesNotMatch(html, /&lt;\/?(code|strong)\b|>(admin|err|role|setup)\.\w+</);
    const res = await post(root, '/admin/users/999/delete', {});
    assert.match(await res.text(), /Utilisateur introuvable/);
  });

  test('MCP_IMAP_ALLOW_REGISTRATION=false overrides the admin area', async () => {
    await post(root, '/admin/registration', { enabled: '1' });
    await main.stop();
    const locked = await start('main.db', { MCP_IMAP_ALLOW_REGISTRATION: 'false' });
    assert.equal((await new Browser(locked.url).request('/signup')).status, 303);
    const { browser } = await login(locked, 'root');
    await post(browser, '/account/lang', { lang: 'en' });
    const html = await (await browser.request('/admin')).text();
    assert.match(html, /Set by the server configuration/);
    assert.doesNotMatch(html, /action="\/admin\/registration"/);
    assert.equal((await post(browser, '/admin/registration', { enabled: '1' })).status, 400);
  });

  test('MCP_IMAP_ACCOUNT_SELF_SERVICE=false leaves /account to administrators', async () => {
    const server = await start('managed.db', { MCP_IMAP_ACCOUNT_SELF_SERVICE: 'false' });
    server.cli('add', 'root');
    server.cli('add', 'dora');
    const store = new Store(join(dataDir, 'managed.db'), env.MCP_IMAP_SECRET_KEY);
    try {
      const dora = store.findUser('dora');
      const { browser, status } = await login(server, 'dora');
      assert.equal(status, 303);

      const settings = { imap: { host: 'localhost', port: 993, secure: true, user: 'dora', password: 'x' }, access: 'read' };
      const consent = async () => {
        const client = await (
          await fetch(`${server.url}/register`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ client_name: 'App', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }),
          })
        ).json();
        const query = new URLSearchParams({
          response_type: 'code',
          client_id: client.client_id,
          redirect_uri: redirectUri,
          code_challenge: pkce().challenge,
          code_challenge_method: 'S256',
        });
        const path = (await browser.request(`/authorize?${query}`)).headers.get('location');
        const html = await (await browser.request(path)).text();
        const request = new URL(path, server.url).searchParams.get('request');
        const res = await post(browser, '/oauth/consent', { request, action: 'approve' });
        return { html, callback: new URL(res.headers.get('location')) };
      };

      const without = await consent();
      assert.match(without.html, /Your administrator manages/);
      assert.doesNotMatch(without.html, /<a href="\/account">/);

      store.saveMailAccount(dora.id, undefined, 'mail', settings);
      const [{ id }] = store.listMailAccounts(dora.id);
      const { callback, html } = await consent();
      assert.ok(callback.searchParams.get('code'), 'connecting an application still works');
      assert.doesNotMatch(html, /Your administrator manages/);

      const before = JSON.stringify([store.listMailAccounts(dora.id), store.listGrants(dora.id), store.getUser(dora.id)]);
      for (const path of ['/account', '/ACCOUNT/', `/account/mail/${id}`]) {
        const res = await browser.request(path);
        assert.equal(res.status, 403, path);
        assert.match(await res.text(), /Your administrator manages/);
      }
      const form = { name: 'more', access: 'full', imap_host: 'localhost', imap_user: 'dora', imap_password: 'y', lang: 'fr', current: PASSWORD, password: 'another password' };
      for (const path of ['mail', `mail/${id}`, `mail/${id}/delete`, `mail/${id}/test`, 'grants/1/revoke', 'lang', 'password']) {
        assert.equal((await post(browser, `/account/${path}`, form)).status, 403, path);
      }
      assert.equal(JSON.stringify([store.listMailAccounts(dora.id), store.listGrants(dora.id), store.getUser(dora.id)]), before);
      assert.equal((await login(server, 'dora')).status, 303, 'the password is unchanged');

      const { browser: admin } = await login(server, 'root');
      assert.equal((await admin.request('/account')).status, 200);
    } finally {
      store.close();
    }
  });

  test('admin area: a deactivated user is marked and cannot become an administrator', async () => {
    const server = await start('inactive.db');
    server.cli('add', 'root');
    server.cli('add', 'dora');
    const store = new Store(join(dataDir, 'inactive.db'), env.MCP_IMAP_SECRET_KEY);
    try {
      const { id } = store.findUser('dora');
      const { browser } = await login(server, 'root');
      const admin = async () => (await browser.request('/admin')).text();
      assert.doesNotMatch(await admin(), /deactivated/);
      store.setUsersActive([id], false);
      const html = await admin();
      assert.match(html, /deactivated/);
      assert.ok(!html.includes(`/admin/users/${id}/role`));
      assert.match(server.cli('list'), /^dora\tuser\t\S+\tdeactivated$/m);
      const res = await post(browser, `/admin/users/${id}/role`, { role: 'admin' });
      assert.equal(res.status, 400);
      assert.match(await res.text(), /deactivated user cannot become an administrator/);
      assert.equal(store.findUser('dora').role, 'user');
    } finally {
      store.close();
    }
  });

  test('saving a mail account on /account keeps its senders, but not for another mailbox', async () => {
    const server = await start('senders.db');
    server.cli('add', 'root');
    const store = new Store(join(dataDir, 'senders.db'), env.MCP_IMAP_SECRET_KEY);
    try {
      const { id: userId } = store.findUser('root');
      const senders = { senders: ['Shop <shop@example.com>'], senderDomains: ['catch.example'] };
      const imap = { host: 'localhost', port: 993, secure: true, user: 'root@example.com', password: 'x' };
      const smtp = { host: 'localhost', port: 465, secure: true, user: imap.user, password: 'x', from: imap.user, saveToSent: true, ...senders };
      const id = store.saveMailAccount(userId, undefined, 'mail', { imap, smtp, access: 'full' });
      const { browser } = await login(server, 'root');
      const save = async (user, extra) => {
        const form = { name: 'mail', access: 'full', imap_host: 'localhost', imap_secure: '1', imap_user: user, smtp_host: 'localhost', smtp_secure: '1', smtp_from: 'New <new@example.com>', ...extra };
        assert.equal((await post(browser, `/account/mail/${id}`, form)).status, 303);
        const { from, senders: list, senderDomains } = store.listMailAccounts(userId)[0].settings.smtp;
        return { from, senders: list, senderDomains };
      };
      assert.deepEqual(await save(imap.user), { from: 'New <new@example.com>', ...senders });
      const none = { from: 'New <new@example.com>', senders: undefined, senderDomains: undefined };
      assert.deepEqual(await save(imap.user, { imap_host: 'other.example.com' }), none);
      store.saveMailAccount(userId, id, 'mail', { imap, smtp, access: 'full' });
      assert.deepEqual(await save('other@example.com'), none);
    } finally {
      store.close();
    }
  });

  test('a connected application sees changed senders without connecting again', async () => {
    const server = await start('changed-senders.db');
    server.cli('add', 'root');
    server.cli('add', 'dora');
    const store = new Store(join(dataDir, 'changed-senders.db'), env.MCP_IMAP_SECRET_KEY);
    const mcp = new Client({ name: 'http-test', version: '0.0.0' });
    try {
      const { id: userId } = store.findUser('dora');
      const imap = { host: 'localhost', port: 993, secure: true, user: 'dora@example.com', password: 'x' };
      const smtp = { host: 'localhost', port: 465, secure: true, user: imap.user, password: 'x', from: imap.user, saveToSent: true };
      store.saveMailAccount(userId, undefined, 'mail', { imap, smtp, access: 'full' });
      const { access } = store.issueTokens(store.createGrant(userId, 'client', ['mail:read', 'mail:organize', 'mail:send'], `${server.url}/mcp`), 600, 600);
      await mcp.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
      const senders = async () => {
        const [a] = JSON.parse((await mcp.callTool({ name: 'list_accounts', arguments: {} })).content[0].text).accounts;
        return [a.defaultSender, a.senders, a.senderDomains];
      };
      assert.deepEqual(await senders(), ['dora@example.com', undefined, undefined]);
      const account = { name: 'mail', from: 'Dora <dora@example.com>', senders: ['Shop <shop@example.com>'], sender_domains: ['catch.example'] };
      assert.deepEqual(await manage(store, { action: 'set_senders', user: 'dora', accounts: [account] }), { ok: true });
      assert.deepEqual(await senders(), [account.from, account.senders, account.sender_domains]);
    } finally {
      await mcp.close();
      store.close();
    }
  });

  test('an empty database is never claimed without a code, whatever emptied it', async () => {
    const server = await start('empty.db', { MCP_IMAP_ALLOW_REGISTRATION: 'true' });
    // Open registration does not hand out the administrator account.
    const visitor = new Browser(server.url);
    await visitor.request('/setup');
    let res = await post(visitor, '/signup', { username: 'intruder', password: PASSWORD, password2: PASSWORD });
    assert.equal(res.headers.get('location'), '/setup');
    assert.equal(server.cli('list'), '');

    // A database from an earlier version: its only user is a regular user and can be deleted.
    const store = new Store(join(dataDir, 'empty.db'));
    try {
      await store.createUser('old', PASSWORD);
      store.db.exec("UPDATE users SET role = 'user'");
      assert.equal((await visitor.request('/setup')).headers.get('location'), '/login');
      store.deleteUser(store.findUser('old').id);
    } finally {
      store.close();
    }
    assert.equal((await visitor.request('/setup')).status, 200);
    const [first, second] = server.codes();
    assert.ok(second && second !== first, 'a new code is needed after the last user was deleted');
    res = await post(visitor, '/setup', setupForm('intruder', first));
    assert.equal(res.status, 403);

    // Concurrent requests with the right code still create only one account.
    const browsers = await Promise.all(['a1', 'a2', 'a3'].map(async (name) => {
      const browser = new Browser(server.url);
      await browser.request('/setup');
      return { name, browser };
    }));
    await Promise.all(browsers.map(({ name, browser }) => post(browser, '/setup', setupForm(name, second))));
    assert.match(server.cli('list'), /^a\d\tadmin\t[^\n]+\n$/);
  });

  test('databases without the role and language columns are migrated', async () => {
    const path = join(dataDir, 'legacy.db');
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path);
    db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO users (username, password_hash, created_at) VALUES ('old', 'x', 0);`);
    db.close();
    const store = new Store(path);
    try {
      assert.deepEqual({ ...store.findUser('old') }, { id: 1, username: 'old', role: 'user', lang: '', active: true, created_at: 0 });
      store.setUserRole(1, 'admin');
      assert.throws(() => store.setUserRole(1, 'user'), /last administrator/);
      assert.throws(() => store.deleteUser(1), /last administrator/);
    } finally {
      store.close();
    }
  });
});
