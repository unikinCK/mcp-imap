// Reuse of an open IMAP connection between tool calls (no mail server needed).
// The server below follows RFC 3501 to the letter: a session keeps its view of the selected
// mailbox and learns about new and removed messages only in reply to NOOP.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ConnectionPool } from '../dist/imap.js';

const serverPath = fileURLToPath(new URL('../dist/index.js', import.meta.url));

class NoopOnlyImapServer {
  /** UIDs currently in the INBOX. */
  uids = [];
  /** How NOOP is answered: 'ok', 'reject' (tagged BAD), 'bye', 'drop' (connection lost) or 'silent'. */
  noop = 'ok';
  connections = 0;
  noops = 0;
  sockets = new Set();

  async listen() {
    this.server = createServer((socket) => this.serve(socket));
    await new Promise((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = this.server.address().port;
  }

  async close() {
    for (const socket of this.sockets) socket.destroy();
    await new Promise((resolve) => this.server.close(resolve));
  }

  serve(socket) {
    this.connections++;
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => {});
    socket.setEncoding('latin1');
    const session = { view: [], send: (line) => socket.write(`${line}\r\n`, 'latin1'), socket };
    session.send('* OK [CAPABILITY IMAP4rev1] ready');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf('\r\n')) >= 0; ) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        this.command(session, line);
      }
    });
  }

  command(session, line) {
    const [, tag, command, args = ''] = /^(\S+) ((?:UID )?\S+) ?(.*)$/i.exec(line);
    const { send, socket } = session;
    switch (command.toUpperCase()) {
      case 'CAPABILITY':
        send('* CAPABILITY IMAP4rev1');
        break;
      case 'LIST':
      case 'LSUB':
        send(args.endsWith('""') ? `* ${command} (\\Noselect) "/" ""` : `* ${command} () "/" INBOX`);
        break;
      case 'SELECT':
      case 'EXAMINE':
        session.view = [...this.uids];
        send(`* ${session.view.length} EXISTS`);
        send('* FLAGS (\\Seen)');
        send('* OK [UIDVALIDITY 1] ok');
        // Without this code imapflow would select the mailbox again for every lock.
        return send(`${tag} OK [${command.toUpperCase() === 'EXAMINE' ? 'READ-ONLY' : 'READ-WRITE'}] done`);
      case 'NOOP':
        this.noops++;
        if (this.noop === 'silent') return;
        if (this.noop === 'reject') return send(`${tag} BAD not now`);
        if (this.noop === 'drop') return socket.destroy();
        if (this.noop === 'bye') return socket.end('* BYE idle for too long\r\n');
        this.sync(session);
        break;
      case 'FETCH':
      case 'UID FETCH':
        this.fetch(session, command.length > 5, args);
        break;
      case 'LOGOUT':
        send('* BYE bye');
        send(`${tag} OK done`);
        return socket.end();
    }
    send(`${tag} OK done`);
  }

  sync(session) {
    for (let i = session.view.length - 1; i >= 0; i--) {
      if (this.uids.includes(session.view[i])) continue;
      session.view.splice(i, 1);
      session.send(`* ${i + 1} EXPUNGE`);
    }
    if (session.view.length !== this.uids.length) session.send(`* ${this.uids.length} EXISTS`);
    session.view = [...this.uids];
  }

  fetch(session, byUid, args) {
    const [from, to = from] = args.split(' ')[0].split(':').map(Number);
    session.view.forEach((uid, index) => {
      const id = byUid ? uid : index + 1;
      if (id < from || id > to) return;
      const items = [
        `UID ${uid}`,
        'FLAGS ()',
        'INTERNALDATE "01-Jan-2026 10:00:00 +0000"',
        'RFC822.SIZE 100',
        `ENVELOPE (NIL "Message ${uid}" NIL NIL NIL NIL NIL NIL NIL "<${uid}@example.com>")`,
        'BODYSTRUCTURE ("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 5 1 NIL NIL NIL NIL)',
      ];
      for (const [, section, start] of args.matchAll(/BODY(?:\.PEEK)?\[([^\]]*)\](?:<(\d+)\.\d+>)?/g)) {
        const full = /^\d/.test(section) && !section.endsWith('MIME') ? 'hello' : '\r\n';
        const data = full.slice(Number(start ?? 0));
        items.push(`BODY[${section}]${start === undefined ? '' : `<${start}>`} {${data.length}}\r\n${data}`);
      }
      session.send(`* ${index + 1} FETCH (${items.join(' ')})`);
    });
  }
}

describe('reused IMAP connection', { timeout: 30_000 }, () => {
  let imap;

  beforeEach(async () => {
    imap = new NoopOnlyImapServer();
    imap.uids = [1, 2];
    await imap.listen();
  });
  afterEach(() => imap.close());

  describe('through the tools', () => {
    let client;

    beforeEach(async () => {
      client = new Client({ name: 'reuse-test', version: '0.0.0' });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [serverPath, '--read-only'],
          env: {
            PATH: process.env.PATH ?? '',
            IMAP_HOST: '127.0.0.1',
            IMAP_PORT: String(imap.port),
            IMAP_SECURE: 'false',
            IMAP_USER: 'user',
            IMAP_PASSWORD: 'secret',
          },
          stderr: 'ignore',
        }),
      );
      assert.deepEqual(await listUids(), [2, 1]);
    });
    afterEach(() => client.close());

    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: { mailbox: 'INBOX', ...args } });
      assert.ok(!result.isError, `${name} failed: ${result.content[0].text}`);
      return JSON.parse(result.content[0].text);
    };
    const listUids = async () => {
      const { total, messages } = await call('list_messages');
      assert.equal(total, messages.length);
      return messages.map((m) => m.uid);
    };

    test('list_messages shows messages that arrived since the last call', async () => {
      imap.uids.push(3);
      assert.deepEqual(await listUids(), [3, 2, 1]);
      assert.equal(imap.connections, 1, 'a healthy connection is reused');
    });

    test('get_message finds a message that arrived since the last call', async () => {
      imap.uids.push(3);
      assert.equal((await call('get_message', { uid: 3 })).subject, 'Message 3');
      assert.equal(imap.connections, 1, 'a healthy connection is reused');
    });

    test('list_messages drops messages that another client removed', async () => {
      imap.uids.shift();
      assert.deepEqual(await listUids(), [2]);
      assert.equal(imap.connections, 1, 'a healthy connection is reused');
    });

    for (const noop of ['reject', 'bye', 'drop']) {
      test(`reconnects when NOOP fails (${noop})`, async () => {
        imap.uids.push(3);
        imap.noop = noop;
        assert.deepEqual(await listUids(), [3, 2, 1]);
        assert.equal(imap.noops, 1);
        assert.equal(imap.connections, 2);
      });
    }
  });

  test('reconnects when the server no longer answers', async () => {
    const pool = new ConnectionPool(200);
    try {
      const state = pool.state({
        name: 'test',
        imap: { host: '127.0.0.1', port: imap.port, secure: false, user: 'user', password: 'secret', tlsRejectUnauthorized: true },
      });
      const first = await pool.connect(state);
      imap.noop = 'silent';
      const second = await pool.connect(state);
      assert.ok(second !== first);
      assert.ok(second.usable);
      assert.ok(!first.usable, 'the dead connection is closed');
      assert.equal(state.client, second);
    } finally {
      await pool.closeAll();
    }
  });
});
