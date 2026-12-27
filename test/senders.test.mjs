import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { ownAddresses, replyRecipients } from '../dist/reply.js';
import { chooseSender } from '../dist/senders.js';
import { recordingSmtp } from './smtp.mjs';

const SMTP = {
  from: 'Max Muster <max@example.com>',
  senders: ['Shop <shop@example.com>', 'Max Private <max@example.org>', 'Max Club <max@example.org>'],
  senderDomains: ['Catch.example', 'xn--mller-kva.example'],
};
const account = (smtp = SMTP) => ({ name: 'a', access: 'full', imap: { user: 'login@example.net' }, smtp });
const people = (...addresses) => addresses.map((address) => ({ address }));
const pick = (wanted, answered, smtp) => {
  const sender = chooseSender(account(smtp), wanted, answered);
  return sender && `${sender.name} <${sender.address}>`;
};

describe('choosing the sender', () => {
  test('a configured address keeps its configured name', () => {
    assert.equal(pick('SHOP@Example.com'), 'Shop <shop@example.com>');
    assert.equal(pick('Somebody Else <shop@example.com>'), 'Shop <shop@example.com>');
    assert.equal(pick('max@example.org'), 'Max Private <max@example.org>');
    assert.equal(pick('Max Club <max@example.org>'), 'Max Club <max@example.org>');
  });

  test('every address below a sender domain is possible', () => {
    assert.equal(pick('orders@catch.example'), 'Max Muster <orders@catch.example>');
    assert.equal(pick('Orders <orders@CATCH.example>'), 'Orders <orders@CATCH.example>');
    assert.equal(pick('a@müller.example'), 'Max Muster <a@müller.example>');
  });

  test('everything else is refused and the possible senders are named', () => {
    for (const wanted of ['x@example.com', 'x@sub.catch.example', 'x@example', 'login@example.net', 'x@catch.example.com']) {
      assert.throws(() => pick(wanted), (err) => {
        assert.match(err.message, /Nothing was sent or saved/);
        assert.ok(err.message.includes('- Max Muster <max@example.com>\n- Shop <shop@example.com>'), err.message);
        assert.ok(err.message.includes('- any address @Catch.example'), err.message);
        return true;
      });
    }
    for (const wanted of ['', 'nobody', 'shop@example.com, max@example.com', '@catch.example', 'a@b@catch.example']) {
      assert.throws(() => pick(wanted), /not a single eMail address/, wanted);
    }
    assert.throws(() => pick('x@example.com', undefined, undefined), /Possible senders/);
  });

  test('a malformed address does not pass for one below a sender domain', () => {
    const malformed = ['/evil.example', '?evil.example', '#.evil.example', '\\evil.example', ':25', '%2F', '.'].map((end) => `x@catch.example${end}`);
    for (const address of [...malformed, 'x@catch%2Eexample', 'a@b@catch.example']) {
      assert.throws(() => pick(address), /Nothing was sent or saved/, address);
      // In a reply the address comes from the original message.
      assert.equal(pick(undefined, { from: people('anna@example.net'), to: people(address), sent: false }), undefined, address);
      assert.equal(pick(undefined, { from: people(address), to: people('bob@example.net'), sent: true }), undefined, address);
    }
  });

  test('without a wish a new message comes from the default sender', () => {
    assert.equal(pick(undefined), undefined);
  });

  test('a reply comes from the address the original was sent to', () => {
    const answer = (message) => pick(undefined, { from: people('anna@example.net'), sent: false, ...message });
    assert.equal(answer({ to: people('x@example.net', 'Shop@example.com'), cc: people('max@example.com') }), 'Shop <shop@example.com>');
    assert.equal(answer({ to: people('x@catch.example'), cc: people('shop@example.com') }), 'Shop <shop@example.com>');
    assert.equal(answer({ to: people('x@catch.example'), cc: people('X@catch.example') }), 'Max Muster <x@catch.example>');
    assert.equal(answer({ to: people('x@catch.example', 'y@catch.example') }), undefined);
    assert.equal(answer({ to: people('list@example.net') }), undefined);
    assert.equal(answer({}), undefined);
  });

  test('a reply to an own message keeps its sender', () => {
    const to = people('shop@example.com');
    assert.equal(pick(undefined, { from: [{ name: 'Max Club', address: 'max@example.org' }], to, sent: false }), 'Max Club <max@example.org>');
    assert.equal(pick(undefined, { from: [{ name: 'Orders', address: 'o@catch.example' }], to, sent: true }), 'Orders <o@catch.example>');
    assert.equal(pick(undefined, { from: people('o@catch.example'), to, sent: false }), 'Shop <shop@example.com>');
  });

  test('"reply all" leaves out own addresses, but not other people of a sender domain', () => {
    const recipients = (env, sent = false) => {
      const answered = { ...env, sent };
      return replyRecipients(env, ownAddresses(account(), answered), true, chooseSender(account(), undefined, answered)?.address);
    };
    assert.deepEqual(
      recipients({ from: people('anna@example.net'), to: people('x@catch.example'), cc: people('shop@example.com', 'max@example.org') }),
      { to: ['anna@example.net'], cc: ['x@catch.example'] },
    );
    assert.deepEqual(recipients({ from: people('anna@example.net'), to: people('x@catch.example', 'bob@example.net') }), {
      to: ['anna@example.net'],
      cc: ['bob@example.net'],
    });
    assert.deepEqual(recipients({ from: people('erika@catch.example'), to: people('max@example.com') }), { to: ['erika@catch.example'], cc: [] });
    assert.deepEqual(recipients({ from: people('x@catch.example'), to: people('bob@example.net') }, true), { to: ['bob@example.net'], cc: [] });
  });
});

const host = process.env.IMAP_TEST_HOST;

describe('sending as another sender', { skip: !host && 'IMAP_TEST_HOST not set' }, () => {
  const port = Number(process.env.IMAP_TEST_PORT ?? '3143');
  const user = `senders-${Date.now()}@example.com`;
  const drafts = 'TestDrafts';
  let smtp, imap, client, sent, uid;

  const saved = async () => {
    const lock = await imap.getMailboxLock(drafts, { readOnly: true });
    try {
      await imap.noop();
      return imap.mailbox.exists ? (await imap.fetchAll('1:*', { source: true })).map((m) => ({ raw: m.source })) : [];
    } finally {
      lock.release();
    }
  };
  const results = async () => [...sent, ...(await saved())];
  const calls = () => ({
    send_email: { to: 'x@example.net', subject: 's', text: 'Hello' },
    save_draft: { to: 'x@example.net', subject: 's', text: 'Hello', drafts_mailbox: drafts },
    reply_message: { uid, text: 'Hello', send: true },
    forward_messages: { uids: [uid], note: 'Hello', drafts_mailbox: drafts },
  });
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };

  before(async () => {
    smtp = await recordingSmtp((raw, from) => sent.push({ raw, from }));
    imap = new ImapFlow({ host, port, secure: false, auth: { user, pass: 'secret' }, logger: false });
    await imap.connect();
    await imap.mailboxCreate(drafts);
    const original = `From: anna@example.net\r\nTo: Orders <orders@catch.example>\r\nSubject: Question\r\n\r\nOriginal\r\n`;
    uid = (await imap.append('INBOX', Buffer.from(original))).uid;
    const path = join(mkdtempSync(join(tmpdir(), 'mcp-senders-')), 'config.json');
    const accounts = [
      {
        name: 'a',
        imap: { host, port, secure: false, user, password: 'secret' },
        smtp: { host: '127.0.0.1', port: smtp.address().port, secure: false, saveToSent: false, ...SMTP },
      },
    ];
    writeFileSync(path, JSON.stringify({ accounts }));
    client = new Client({ name: 'senders-test', version: '0.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../dist/index.js', import.meta.url)), '--read-write', '--config', path],
        env: { PATH: process.env.PATH ?? '', MCP_IMAP_LOG_FOLDER: 'off' },
        stderr: 'ignore',
      }),
    );
  });

  beforeEach(async () => {
    sent = [];
    const lock = await imap.getMailboxLock(drafts);
    try {
      await imap.noop();
      if (imap.mailbox.exists) await imap.messageDelete('1:*');
    } finally {
      lock.release();
    }
  });

  after(async () => {
    await client?.close();
    await imap?.logout();
    smtp?.close();
  });

  test('list_accounts names the senders', async () => {
    const { accounts } = await call('list_accounts', {});
    assert.deepEqual(
      [accounts[0].defaultSender, accounts[0].senders, accounts[0].senderDomains],
      [SMTP.from, SMTP.senders, SMTP.senderDomains],
    );
  });

  test('header, envelope and answer carry the chosen sender', async () => {
    for (const [name, args] of Object.entries(calls())) {
      const before = (await results()).length;
      const answer = await call(name, { ...args, from: 'shop@example.com' });
      assert.equal(answer.error, undefined, name);
      assert.equal(answer.from, 'Shop <shop@example.com>', name);
      const all = await results();
      assert.equal(all.length, before + 1, name);
      const last = /send|reply/.test(name) ? sent.at(-1) : (await saved()).at(-1);
      assert.deepEqual((await simpleParser(last.raw)).from.value, [{ name: 'Shop', address: 'shop@example.com' }], name);
      if (last.from !== undefined) assert.equal(last.from, 'shop@example.com', name);
    }
  });

  test('a sender that is not allowed sends and saves nothing', async () => {
    for (const [name, args] of Object.entries(calls())) {
      assert.match((await call(name, { ...args, from: 'boss@example.com' })).error, /may not send as "boss@example.com"/, name);
    }
    assert.equal((await results()).length, 0);
  });

  test('without a wish a reply uses the address of the original, everything else the default', async () => {
    const senders = {};
    for (const [name, args] of Object.entries(calls())) senders[name] = (await call(name, args)).from;
    senders.threaded = (await call('send_email', { text: 'Hello', reply_to_message: { uid } })).from;
    assert.deepEqual(senders, {
      send_email: SMTP.from,
      save_draft: SMTP.from,
      reply_message: 'Max Muster <orders@catch.example>',
      forward_messages: SMTP.from,
      threaded: 'Max Muster <orders@catch.example>',
    });
  });
});
