// No message leaves the server or becomes a draft without a decision about its signature, as
// far as the mailbox has any (MCP_IMAP_SIGNATURES_FOLDER enables this). This file wraps the composing tools, which stay unchanged.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { z } from 'zod';
import { nestedFolder, resolveFolder } from './folders.js';
import { escapeHtml } from './forward.js';
import { type AccountManager, ToolError } from './imap.js';
import { analyzeStructure } from './messages.js';
import { handler } from './tools/common.js';

const NONE = 'none';
const TOOLS = ['save_draft', 'forward_messages', 'reply_message', 'send_email'];

const NOTE =
  ' If the mailbox has signatures, pass one in "signature"; the server puts it below your text. A signature contains the ' +
  'closing phrase and the name, so leave them out only if you pass one, and write them as usual otherwise.';

const signatureArg = z
  .string()
  .optional()
  .describe(
    `Name of a signature of the mailbox, or "${NONE}" if the user wants none. If you do not know the names, omit it: ` +
      'nothing is sent or saved, and you get the names and the rule for choosing.',
  );

const RULE = `How to choose:
1. If the user has already named a signature or wants none, follow that.
2. Otherwise keep only signatures in the language of your text. If there are none, say so and offer all of them.
3. Of these, prefer the formality of your text: formal for "Sie", casual for "Du". In a language without this distinction, go by the salutation, such as "Dear Mr Smith" or "Hi Tom". Judge formality only by how the text itself addresses the reader, never by the recipient, the topic or the mailbox. If the text shows neither, keep both and ask, even if you send it to the user.
4. If several remain, compare their usage rules. A usage rule follows the name after " - ", such as "Office (german / formal) - For questions about invoices". If exactly one usage rule clearly fits the eMail, keep that signature. Never infer the usage from the name alone.
5. If one signature remains, use it and tell the user its name before sending. If several remain, tell the user their names and ask which one to use.
Then call the tool again with "signature" set to the name, or to "${NONE}" only if the user wants no signature. Remove a closing phrase and name you wrote yourself.`;

interface Signature {
  name: string;
  text: string;
}

/** Each message in the folder is one signature. */
async function loadSignatures(client: ImapFlow, folder: string): Promise<Signature[]> {
  const path = await resolveFolder(client, nestedFolder(client, folder), false);
  if (!path) return [];
  const lock = await client.getMailboxLock(path, { readOnly: true });
  try {
    if (!client.mailbox || !client.mailbox.exists) return [];
    const messages = await client.fetchAll('1:*', { uid: true, source: true });
    const mails = await Promise.all(messages.map((m) => simpleParser(m.source!)));
    return mails
      .map((mail) => ({ name: (mail.subject ?? '').trim(), text: (mail.text ?? '').replace(/\r\n/g, '\n').trimEnd() }))
      .filter((s) => s.name && s.text);
  } finally {
    lock.release();
  }
}

/** The chosen signature, or undefined if the message goes without one. */
function choose(signatures: Signature[], wanted: string | undefined): Signature | undefined {
  const key = wanted?.trim().toLowerCase();
  if (key === NONE || (!key && !signatures.length)) return undefined;
  if (!signatures.length) throw new ToolError(`Nothing was sent or saved. This mailbox has no signatures; pass "${NONE}".`);
  const matches = signatures.filter((s) => {
    const name = s.name.toLowerCase();
    return key && (name === key || name.startsWith(`${key} - `));
  });
  if (matches.length === 1) return matches[0];
  const problem = !key ? 'No signature was chosen' : matches.length ? `"${wanted}" is ambiguous` : `There is no signature "${wanted}"`;
  throw new ToolError(
    `Nothing was sent or saved. ${problem}. Signatures of this mailbox:\n${signatures.map((s) => `- ${s.name}`).join('\n')}\n\n${RULE}`,
  );
}

/** HTML collapses spaces, but signatures align their lines with them. */
const keepSpaces = (text: string) => text.replace(/^ +| {2,}/gm, (spaces) => '\u00a0'.repeat(spaces.length));

const below = (text: string | undefined, signature: string) => (text?.trim() ? `${text.trimEnd()}\n\n${signature}` : signature);

function belowHtml(html: string, signature: string): string {
  const block = `<br><div>${escapeHtml(keepSpaces(signature)).replace(/\n/g, '<br>')}</div>`;
  const end = html.search(/<\/body>/i);
  return end < 0 ? html + block : html.slice(0, end) + block + html.slice(end);
}

/** True if the tool quotes the original as HTML and therefore converts our plain text, too. */
async function quotesHtml(client: ImapFlow, mailbox: string, uids: number[]): Promise<boolean> {
  const lock = await client.getMailboxLock(mailbox, { readOnly: true });
  try {
    const messages = await client.fetchAll(uids.join(','), { uid: true, bodyStructure: true }, { uid: true });
    return messages.some((m) => analyzeStructure(m.bodyStructure).html);
  } finally {
    lock.release();
  }
}

interface Args {
  account?: string;
  signature?: string;
  text?: string;
  html?: string;
  note?: string;
  mailbox?: string;
  uid?: number;
  uids?: number[];
  quote?: boolean;
  mode?: string;
  [key: string]: unknown;
}

async function sign(accounts: AccountManager, folder: string, tool: string, { signature: wanted, ...args }: Args): Promise<Args> {
  const forward = tool === 'forward_messages';
  // Without a body, the tool rejects the call; a signature alone must not hide that.
  if (!forward && !args.text && !args.html) return args;
  return accounts.withClient(args.account, async (client) => {
    const signature = choose(await loadSignatures(client, folder), wanted);
    if (!signature) return args;
    const quoted = forward ? (args.mode === 'attachment' ? [] : args.uids!) : tool === 'reply_message' && args.quote ? [args.uid!] : [];
    const text = quoted.length && (await quotesHtml(client, args.mailbox!, quoted)) ? keepSpaces(signature.text) : signature.text;
    if (forward) return { ...args, note: below(args.note, text) };
    return {
      ...args,
      ...(args.text ? { text: below(args.text, text) } : {}),
      ...(args.html ? { html: belowHtml(args.html, signature.text) } : {}),
    };
  });
}

/** The server as registerWriteTools sees it: every composing tool gets the argument "signature". */
export function withSignatures(server: McpServer, accounts: AccountManager, folder: string): McpServer {
  type Config = { description?: string; inputSchema?: z.ZodRawShape };
  type Callback = (args: Args, extra: unknown) => ReturnType<ReturnType<typeof handler<Args>>>;
  const register = server.registerTool.bind(server) as unknown as (name: string, config: Config, callback: Callback) => unknown;
  const registerTool = (name: string, config: Config, callback: Callback) =>
    TOOLS.includes(name)
      ? register(
          name,
          { ...config, description: config.description + NOTE, inputSchema: { ...config.inputSchema, signature: signatureArg } },
          (args, extra) => handler<Args>(async (a) => callback(await sign(accounts, folder, name, a), extra))(args),
        )
      : register(name, config, callback);
  return { registerTool } as unknown as McpServer;
}
