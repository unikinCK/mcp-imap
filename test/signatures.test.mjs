// Signatures of the mailbox. Runs against the IMAP server
// of IMAP_TEST_HOST like integration.test.mjs; a small SMTP server of its own records what is sent.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

const host = process.env.IMAP_TEST_HOST;
const port = process.env.IMAP_TEST_PORT ?? '3143';
const user = process.env.IMAP_TEST_USER ?? `signatures-${Date.now()}@example.com`;
const password = process.env.IMAP_TEST_PASSWORD ?? 'secret';

const APPLE = '-- \n\nViele Grüße,\nMax\n\n     Zentrale:  Weg 1\n               50670 Köln';
const OFFICE = '-- \n\nMit freundlichen Grüßen,\nMax Muster';
const NAMES = ['Büro (german / formal)', 'Apple (german / casual) - Für Freunde'];
const TOOLS = ['save_draft', 'forward_messages', 'reply_message', 'send_email'];

let smtp, imap, client, sent, folder, drafts, uids;

function serveSmtp(socket) {
  let data = false;
  let buffer = '';
  socket.setEncoding('latin1');
  socket.on('error', () => {});
  socket.write('220 test\r\n');
  socket.on('data', (chunk) => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf(data ? '\r\n.\r\n' : '\r\n')) >= 0; ) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + (data ? 5 : 2));
      if (data) sent.push(Buffer.from(`${line}\r\n`.replace(/^\.\./gm, '.'), 'latin1'));
      data = !data && /^DATA/i.test(line);
      socket.write(data ? '354 go\r\n' : '250 ok\r\n');
    }
  });
}

const message = (subject, body, type = 'text/plain') =>
  Buffer.from(
    `From: anna@example.com\r\nTo: ${user}\r\nSubject: =?utf-8?B?${Buffer.from(subject).toString('base64')}?=\r\n` +
      `MIME-Version: 1.0\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${body.replace(/\n/g, '\r\n')}\r\n`,
  );

const messages = async (path) => {
  const lock = await imap.getMailboxLock(path, { readOnly: true });
  try {
    await imap.noop(); // the folder may still be open from the previous call
    if (!imap.mailbox.exists) return [];
    return (await imap.fetchAll('1:*', { source: true })).map((m) => m.source);
  } finally {
    lock.release();
  }
};

async function call(name, args) {
  const result = await client.callTool({ name, arguments: args });
  return { error: result.isError ? result.content[0].text : undefined };
}

/** Every composing tool with the text "Hallo", the function that returns its results, and its arguments. */
const calls = () => ({
  send_email: { args: { to: 'x@example.com', subject: 's', text: 'Hallo\n' }, results: async () => sent },
  save_draft: { args: { to: 'x@example.com', subject: 's', text: 'Hallo\n', drafts_mailbox: drafts }, results: () => messages(drafts) },
  reply_message: { args: { uid: uids.plain, text: 'Hallo\n', send: true }, results: async () => sent },
  forward_messages: { args: { uids: [uids.plain], note: 'Hallo\n', drafts_mailbox: drafts }, results: () => messages(drafts) },
});

const text = async (raw) => (await simpleParser(raw)).text.replace(/\r\n/g, '\n').trimEnd();

describe('signatures', { skip: !host && 'IMAP_TEST_HOST not set' }, () => {
  const connect = async (extra = {}) => {
    const connected = new Client({ name: 'signatures-test', version: '0.0.0' });
    await connected.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../dist/index.js', import.meta.url)), '--read-write'],
        env: {
          PATH: process.env.PATH ?? '',
          IMAP_HOST: host,
          IMAP_PORT: port,
          IMAP_SECURE: 'false',
          IMAP_USER: user,
          IMAP_PASSWORD: password,
          SMTP_HOST: '127.0.0.1',
          SMTP_PORT: String(smtp.address().port),
          SMTP_SECURE: 'false',
          SMTP_FROM: 'max@example.com',
          MCP_IMAP_LOG_FOLDER: 'off',
          ...extra,
        },
        stderr: 'ignore',
      }),
    );
    return connected;
  };

  before(async () => {
    smtp = createServer(serveSmtp);
    await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    imap = new ImapFlow({ host, port: Number(port), secure: false, auth: { user, pass: password }, logger: false });
    await imap.connect();
    const path = (...names) => names.join(imap.namespace?.delimiter || '.');
    folder = path('Configuration', 'Signatures');
    drafts = 'TestDrafts';
    await imap.mailboxCreate(drafts);
    const plain = await imap.append('INBOX', message('Frage', 'Original'));
    const html = await imap.append('INBOX', message('Frage', '<p>Original</p>', 'text/html'));
    uids = { plain: plain.uid, html: html.uid };
    client = await connect({ MCP_IMAP_SIGNATURES_FOLDER: 'Configuration/Signatures' });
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

  test('exactly the composing tools have the argument', async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.filter((t) => t.inputSchema.properties?.signature).map((t) => t.name).sort(), [...TOOLS].sort());
  });

  test('a mailbox without signatures works as before', async () => {
    for (const [name, { args, results }] of Object.entries(calls())) {
      const before = (await results()).length;
      assert.equal((await call(name, args)).error, undefined, name);
      const all = await results();
      assert.equal(all.length, before + 1, name);
      assert.match(await text(all.at(-1)), /^Hallo(\n|$)/, name);
      assert.match((await call(name, { ...args, signature: 'Apple' })).error, /has no signatures/, name);
    }
  });

  test('without a valid choice nothing is sent or saved', async () => {
    await imap.mailboxCreate(folder);
    await imap.append(folder, message(NAMES[0], OFFICE));
    await imap.append(folder, message(NAMES[1], APPLE));
    for (const [name, { args, results }] of Object.entries(calls())) {
      for (const signature of [undefined, '', 'Unbekannt']) {
        const { error } = await call(name, { ...args, signature });
        assert.match(error, /Nothing was sent or saved/, name);
        assert.match(error, /How to choose/, name);
        for (const n of NAMES) assert.ok(error.includes(`- ${n}\n`), name);
      }
      assert.equal((await results()).length, 0, name);
    }
  });

  test('the chosen signature stands once, unchanged, below the own text', async () => {
    for (const [name, { args, results }] of Object.entries(calls())) {
      const before = (await results()).length;
      assert.equal((await call(name, { ...args, signature: 'apple (german / casual)' })).error, undefined, name);
      const all = await results();
      assert.equal(all.length, before + 1, name);
      const body = await text(all.at(-1));
      assert.ok(body.startsWith(`Hallo\n\n${APPLE}`), `${name}: ${body}`);
      assert.equal(body.split('Viele Grüße').length, 2, name);
      if (/reply|forward/.test(name)) assert.ok(body.indexOf('Original') > body.indexOf('Köln'), name);
    }
  });

  test('"none" goes without a signature', async () => {
    for (const [name, { args, results }] of Object.entries(calls())) {
      const before = (await results()).length;
      assert.equal((await call(name, { ...args, signature: 'None' })).error, undefined, name);
      const all = await results();
      assert.equal(all.length, before + 1, name);
      assert.ok(!(await text(all.at(-1))).includes('Grüße'), name);
    }
  });

  test('HTML keeps the alignment', async () => {
    const aligned = 'Max<br><br>' + '\u00a0'.repeat(5) + 'Zentrale:' + '\u00a0'.repeat(2) + 'Weg 1<br>' + '\u00a0'.repeat(15) + '50670 Köln';
    const signature = NAMES[1];
    await call('send_email', { to: 'x@example.com', subject: 's', text: 'Hallo', html: '<html><body><p>Hallo</p></body></html>', signature });
    await call('reply_message', { uid: uids.html, text: 'Hallo', send: true, signature });
    await call('forward_messages', { uids: [uids.html], note: 'Hallo', drafts_mailbox: drafts, signature });
    const all = [...sent, ...(await messages(drafts))];
    assert.equal(all.length, 3);
    for (const raw of all) {
      const { html } = await simpleParser(raw);
      assert.ok(html.includes(aligned), html);
      assert.equal(html.split('Viele Grüße').length, 2);
    }
    const { html, text: plain } = await simpleParser(all[0]);
    assert.match(html, /Köln<\/div><\/body>/);
    assert.ok(plain.includes(APPLE));
  });

  test('a call without a body is rejected as before', async () => {
    assert.match((await call('send_email', { to: 'x@example.com', signature: NAMES[0] })).error, /text or html/);
    assert.equal(sent.length, 0);
  });

  test('the tools cannot change the signatures', async () => {
    const delimiter = imap.namespace?.delimiter || '.';
    const other = `Other${delimiter}Signatures`;
    await imap.mailboxCreate(other);
    const before = (await messages(folder)).length;
    const draft = { to: 'x@example.com', subject: 'Planted', text: 'Hallo', signature: 'none' };
    for (const [name, args] of [
      ['save_draft', { ...draft, drafts_mailbox: folder }],
      ['save_draft', { ...draft, drafts_mailbox: folder.toUpperCase() }],
      ['save_draft', { ...draft, drafts_mailbox: `${folder}${delimiter}` }],
      ['copy_messages', { uids: [uids.plain], destination: folder }],
      ['move_messages', { uids: [uids.plain], destination: folder }],
      ['delete_messages', { mailbox: folder, uids: [1], permanent: true }],
      ['delete_mailbox', { path: folder }],
      ['delete_mailbox', { path: 'Configuration' }],
      ['rename_mailbox', { path: folder, new_path: 'Elsewhere' }],
      ['rename_mailbox', { path: 'Configuration', new_path: 'Elsewhere' }],
      ['rename_mailbox', { path: 'Other', new_path: 'Configuration' }],
    ]) assert.match((await call(name, args)).error ?? '', /signatures of the mailbox/, `${name} ${JSON.stringify(args)}`);
    assert.equal((await messages(folder)).length, before);
  });

  test('without the setting nothing changes, even if the folder exists', async () => {
    const plain = await connect();
    try {
      const { tools } = await plain.listTools();
      for (const tool of tools.filter((t) => TOOLS.includes(t.name))) {
        assert.equal(tool.inputSchema.properties.signature, undefined, tool.name);
        assert.doesNotMatch(tool.description, /signature/i, tool.name);
      }
      const result = await plain.callTool({ name: 'send_email', arguments: { to: 'x@example.com', subject: 's', text: 'Hallo' } });
      assert.ok(!result.isError, result.content[0].text);
      assert.equal(await text(sent.at(-1)), 'Hallo');
    } finally {
      await plain.close();
    }
  });
});
