import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { ImapFlow } from 'imapflow';
import { resolveFolder } from '../dist/folders.js';

/** A client whose personal namespace is "INBOX.", recording the folders it is asked to create. */
function fakeClient(existing = ['INBOX']) {
  const created = [];
  return {
    created,
    namespace: { prefix: 'INBOX.', delimiter: '.' },
    list: async () => existing.map((path) => ({ path })),
    mailboxCreate: async (path) => created.push(path),
  };
}

test('resolveFolder creates a configured folder inside the personal namespace', async () => {
  const client = fakeClient();
  assert.equal(await resolveFolder(client, 'MCP Notes', true), 'INBOX.MCP Notes');
  assert.deepEqual(client.created, ['INBOX.MCP Notes']);
});

test('resolveFolder does not prefix a folder that already carries the namespace prefix', async () => {
  const client = fakeClient();
  assert.equal(await resolveFolder(client, 'INBOX.MCP Notes', true), 'INBOX.MCP Notes');
  assert.deepEqual(client.created, ['INBOX.MCP Notes']);
});

test('resolveFolder uses the server spelling of a differently cased namespace prefix', async () => {
  const client = fakeClient();
  // folderCandidates already considers "inbox.MCP Notes" prefixed; creating it as configured
  // would let imapflow add the prefix again ("INBOX.inbox.MCP Notes"), a folder the lookup
  // never finds again. The server's spelling is what has to reach mailboxCreate().
  assert.equal(await resolveFolder(client, 'inbox.MCP Notes', true), 'INBOX.MCP Notes');
  assert.deepEqual(client.created, ['INBOX.MCP Notes']);
});

test('resolveFolder finds an existing folder regardless of case and creates nothing', async () => {
  const client = fakeClient(['INBOX', 'INBOX.MCP Notes']);
  assert.equal(await resolveFolder(client, 'inbox.mcp notes', true), 'INBOX.MCP Notes');
  assert.deepEqual(client.created, []);
});

test('resolveFolder returns undefined for a missing folder when not creating', async () => {
  const client = fakeClient();
  assert.equal(await resolveFolder(client, 'inbox.MCP Notes', false), undefined);
  assert.deepEqual(client.created, []);
});

/**
 * A minimal IMAP server announcing the personal namespace "INBOX.", just enough for a real
 * ImapFlow client to log in, list folders and create one. Returns the CREATE paths it received.
 */
async function fakeImapServer() {
  const folders = ['INBOX'];
  const created = [];
  const server = createServer((socket) => {
    let buffer = '';
    socket.write('* OK ready\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const [tag, command = ''] = line.split(' ');
        const reply = (text) => socket.write(`${text}\r\n`);
        switch (command.toUpperCase()) {
          case 'CAPABILITY':
            reply('* CAPABILITY IMAP4rev1 NAMESPACE CHILDREN');
            reply(`${tag} OK capability done`);
            break;
          case 'LOGIN':
            reply(`${tag} OK login done`);
            break;
          case 'NAMESPACE':
            reply('* NAMESPACE (("INBOX." ".")) NIL NIL');
            reply(`${tag} OK namespace done`);
            break;
          case 'LIST':
            for (const folder of folders) reply(`* LIST (\\HasNoChildren) "." "${folder}"`);
            reply(`${tag} OK list done`);
            break;
          case 'CREATE': {
            const path = line.match(/"((?:[^"\\]|\\.)*)"\s*$/)?.[1].replace(/\\(.)/g, '$1');
            created.push(path);
            folders.push(path);
            reply(`${tag} OK create done`);
            break;
          }
          case 'LOGOUT':
            reply('* BYE bye');
            reply(`${tag} OK logout done`);
            break;
          default:
            reply(`${tag} OK done`);
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, created, port: server.address().port };
}

test('resolveFolder through a real ImapFlow client creates the folder the lookup finds again', async () => {
  const { server, created, port } = await fakeImapServer();
  const client = new ImapFlow({
    host: '127.0.0.1',
    port,
    secure: false,
    auth: { user: 'user@example.com', pass: 'secret' },
    logger: false,
  });
  try {
    await client.connect();
    assert.equal(client.namespace?.prefix, 'INBOX.');
    // imapflow's mailboxCreate() would prefix "inbox.MCP Notes" a second time; resolveFolder
    // has to hand it the server's spelling so the CREATE below is the folder it returns.
    assert.equal(await resolveFolder(client, 'inbox.MCP Notes', true), 'INBOX.MCP Notes');
    assert.deepEqual(created, ['INBOX.MCP Notes']);
    assert.equal(await resolveFolder(client, 'inbox.MCP Notes', true), 'INBOX.MCP Notes');
    assert.deepEqual(created, ['INBOX.MCP Notes']);
  } finally {
    await client.logout().catch(() => client.close());
    server.close();
  }
});
