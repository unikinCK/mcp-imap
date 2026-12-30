import assert from 'node:assert/strict';
import { test } from 'node:test';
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

test('resolveFolder treats the namespace prefix case-insensitively when creating', async () => {
  const client = fakeClient();
  // folderCandidates already considers "inbox.MCP Notes" prefixed; creating
  // "INBOX.inbox.MCP Notes" would leave a folder the lookup never finds again.
  assert.equal(await resolveFolder(client, 'inbox.MCP Notes', true), 'inbox.MCP Notes');
  assert.deepEqual(client.created, ['inbox.MCP Notes']);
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
