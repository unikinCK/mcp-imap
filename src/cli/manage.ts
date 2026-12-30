import { ImapFlow } from 'imapflow';
import { z } from 'zod';
import { ACCESS_LEVELS, ConfigError, type ImapSettings } from '../config.js';
import { normalizeScopes } from '../http/oauth.js';
import { type MailAccountSettings, sameMailbox, sameServer, type ServerAddress, Store, type User } from '../http/store.js';
import { parseSender } from '../senders.js';

/**
 * `mcp-imap manage`: lets another program on the same machine manage users and their mail accounts.
 * Reads one JSON request from stdin and prints one JSON response. It takes no arguments, so no
 * password shows up in a process list and a sudo rule can allow exactly this command. No response
 * contains a stored password.
 */

const name = z.string().regex(/^[A-Za-z0-9._-]{1,50}$/, 'Invalid account name.');
const port = z.number().int().min(1).max(65535);
const password = z.string().min(1);
const sender = z.string().refine((value) => parseSender(value) !== undefined, 'Not a single eMail address.');
const senders = z.array(sender).max(500);
const senderDomains = z.array(z.string().regex(/^[^\s@]+$/, 'Not a domain.')).max(500);

const accountSchema = z.strictObject({
  name,
  access: z.enum(ACCESS_LEVELS as [string, ...string[]]),
  imap: z.strictObject({
    host: z.string().min(1),
    port: port.default(993),
    secure: z.boolean().default(true),
    user: z.string().min(1),
    /** Omitted: the stored password of the account stays. */
    password: password.optional(),
  }),
  /**
   * Signs in with the user and password of the IMAP server, unless a separate login is stored for the
   * same mailbox and SMTP server. Omitted: the account cannot send.
   */
  smtp: z
    .strictObject({
      host: z.string().min(1),
      port: port.default(465),
      secure: z.boolean().default(true),
      from: z.string().min(1),
      /** Further senders and domains with any address. Omitted: the stored ones of the mailbox stay. */
      senders: senders.optional(),
      sender_domains: senderDomains.optional(),
      save_to_sent: z.boolean().default(true),
    })
    .optional(),
});

const requestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({
    action: z.literal('save'),
    /** Name of the user to change; omitted: a new user is created. */
    user: z.string().min(1).optional(),
    username: z.string(),
    password: password.optional(),
    active: z.boolean(),
    accounts: z.array(accountSchema).max(100),
  }),
  /** Changes nothing but the senders of the named accounts; accounts that are gone or cannot send are skipped. */
  z.strictObject({
    action: z.literal('set_senders'),
    user: z.string().min(1),
    accounts: z.array(z.strictObject({ name, from: sender, senders, sender_domains: senderDomains })).min(1).max(100),
  }),
  z.strictObject({ action: z.enum(['activate', 'deactivate', 'delete']), users: z.array(z.string().min(1)).min(1) }),
]);

type AccountRequest = z.infer<typeof accountSchema>;

export type ManageErrorCode =
  | 'invalid_request'
  | 'user_not_found'
  | 'user_exists'
  | 'user_protected'
  | 'account_password_required'
  | 'account_password_refused'
  | 'account_unreachable'
  | 'failed';

class ManageError extends Error {
  constructor(
    readonly code: ManageErrorCode,
    message: string,
    readonly subject?: string,
  ) {
    super(message);
  }
}

export type VerifyImap = (imap: ImapSettings) => Promise<void>;

/** Signs in to the IMAP server and out again. */
const verifyImap: VerifyImap = async (imap) => {
  const client = new ImapFlow({
    host: imap.host,
    port: imap.port,
    secure: imap.secure,
    auth: { user: imap.user, pass: imap.password },
    tls: { rejectUnauthorized: imap.tlsRejectUnauthorized },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    await client.logout();
  } catch (err) {
    client.close();
    throw err;
  }
};

function manageableUser(store: Store, username: string): User {
  const user = store.findUser(username);
  if (!user) throw new ManageError('user_not_found', `User "${username}" not found.`, username);
  if (user.role === 'admin') {
    throw new ManageError('user_protected', `User "${user.username}" is an administrator and cannot be managed here.`, user.username);
  }
  return user;
}

/** The certificate check is not part of a request: it stays as stored for the same server and is on otherwise. */
function keptTls(stored: (ServerAddress & { tlsRejectUnauthorized: boolean }) | undefined, next: ServerAddress): boolean {
  return stored && sameServer(stored, next) ? stored.tlsRejectUnauthorized : true;
}

/** The stored SMTP login if it differs from the IMAP login and mailbox and servers are the same. */
function separateSmtpLogin(request: AccountRequest, previous?: MailAccountSettings): { user?: string; password?: string } | undefined {
  if (!previous?.smtp || !request.smtp || !sameMailbox(previous, request)) return undefined;
  const { imap, smtp } = previous;
  return smtp.user === imap.user && smtp.password === imap.password ? undefined : { user: smtp.user, password: smtp.password };
}

function settingsOf(request: AccountRequest, previous?: MailAccountSettings): MailAccountSettings {
  // A stored password belongs to one mailbox and goes to no server it was not entered for.
  const kept = previous && sameMailbox(previous, request) ? previous : undefined;
  const secret = request.imap.password ?? kept?.imap.password;
  if (secret === undefined) {
    throw new ManageError('account_password_required', `Mail account "${request.name}" needs a password.`, request.name);
  }
  const { host, user, secure } = request.imap;
  // A login of its own for the SMTP server (set in the web UI) stays; the IMAP password must not go there instead.
  const smtpLogin = separateSmtpLogin(request, previous) ?? { user, password: secret };
  return {
    access: request.access as MailAccountSettings['access'],
    imap: { host, port: request.imap.port, secure, user, password: secret, tlsRejectUnauthorized: keptTls(previous?.imap, request.imap) },
    smtp: request.smtp && {
      host: request.smtp.host,
      port: request.smtp.port,
      secure: request.smtp.secure,
      ...smtpLogin,
      from: request.smtp.from,
      senders: request.smtp.senders ?? kept?.smtp?.senders,
      senderDomains: request.smtp.sender_domains ?? kept?.smtp?.senderDomains,
      tlsRejectUnauthorized: keptTls(previous?.smtp, request.smtp),
      saveToSent: request.smtp.save_to_sent,
    },
  };
}

async function save(store: Store, request: Extract<z.infer<typeof requestSchema>, { action: 'save' }>, verify: VerifyImap) {
  const names = request.accounts.map((a) => a.name);
  if (new Set(names).size !== names.length) throw new ManageError('invalid_request', 'Account names must be unique.');
  const user = request.user === undefined ? undefined : manageableUser(store, request.user);
  const other = store.findUser(request.username);
  if (other && other.id !== user?.id) throw new ManageError('user_exists', `User "${other.username}" already exists.`, other.username);

  const stored = user ? store.listMailAccounts(user.id) : [];
  const accounts = request.accounts.map((a) => ({
    name: a.name,
    settings: settingsOf(a, stored.find((s) => s.name === a.name)?.settings),
  }));
  await Promise.all(
    accounts.map(async (account, i) => {
      if (request.accounts[i]!.imap.password === undefined) return;
      try {
        await verify(account.settings.imap);
      } catch (err) {
        const refused = (err as { authenticationFailed?: boolean }).authenticationFailed === true;
        throw refused
          ? new ManageError('account_password_refused', `The mail server refused the password of "${account.name}".`, account.name)
          : new ManageError('account_unreachable', `The mail server of "${account.name}" could not be reached.`, account.name);
      }
    }),
  );
  await store.saveManagedUser(user?.id, {
    username: request.username,
    password: request.password,
    active: request.active,
    accounts,
  });
}

function describeUser(store: Store, user: User) {
  return {
    username: user.username,
    role: user.role,
    active: user.active,
    accounts: store.listMailAccounts(user.id).map(({ name: accountName, settings }) => ({
      name: accountName,
      access: settings.access,
      imap: { host: settings.imap.host, port: settings.imap.port, secure: settings.imap.secure, user: settings.imap.user },
      smtp: settings.smtp && {
        host: settings.smtp.host,
        port: settings.smtp.port,
        secure: settings.smtp.secure,
        from: settings.smtp.from,
        ...(settings.smtp.senders && { senders: settings.smtp.senders }),
        ...(settings.smtp.senderDomains && { sender_domains: settings.smtp.senderDomains }),
        save_to_sent: settings.smtp.saveToSent,
      },
    })),
    connections: store.listGrants(user.id).map((grant) => ({
      id: grant.id,
      application: grant.client_name || grant.client_id,
      scopes: normalizeScopes(grant.scopes),
      connected_at: grant.created_at,
      renewed_at: grant.last_used_at,
    })),
  };
}

/** Carries out one request. Always answers; errors never contain a value from the request's secrets. */
export async function manage(store: Store, input: unknown, verify: VerifyImap = verifyImap): Promise<Record<string, unknown>> {
  try {
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ManageError('invalid_request', `${issue?.path.join('.') || 'request'}: ${issue?.message ?? 'invalid'}`);
    }
    const request = parsed.data;
    switch (request.action) {
      case 'list':
        return { ok: true, users: store.listUsers().map((user) => describeUser(store, user)) };
      case 'save':
        await save(store, request, verify);
        return { ok: true };
      case 'set_senders':
        store.setSenders(
          manageableUser(store, request.user).id,
          request.accounts.map((a) => ({ name: a.name, from: a.from, senders: a.senders, senderDomains: a.sender_domains })),
        );
        return { ok: true };
      default: {
        const ids = request.users.map((username) => manageableUser(store, username).id);
        if (request.action === 'delete') store.deleteUsers(ids);
        else store.setUsersActive(ids, request.action === 'activate');
        return { ok: true };
      }
    }
  } catch (err) {
    const known = err instanceof ManageError ? err : new ManageError('failed', (err as Error).message);
    return { ok: false, error: { code: known.code, message: known.message, subject: known.subject } };
  }
}

export async function manageCommand(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (args.length || process.stdin.isTTY) {
    throw new ConfigError('Usage: mcp-imap manage < request.json (one JSON request on stdin, no arguments)');
  }
  if (!env.MCP_IMAP_SECRET_KEY) throw new ConfigError('MCP_IMAP_SECRET_KEY is required.');
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  let input: unknown;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    // The parser's own message can quote the input, which may hold passwords.
    input = undefined;
  }
  const store = new Store(env.MCP_IMAP_DB || './data/mcp-imap.db', env.MCP_IMAP_SECRET_KEY);
  try {
    const response = await manage(store, input);
    process.stdout.write(`${JSON.stringify(response)}\n`);
    if (!response.ok) process.exitCode = 1;
  } finally {
    store.close();
  }
}
