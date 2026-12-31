import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { type AccessLevel, type AccountConfig, accessLevelOf, type ImapSettings, type SmtpSettings } from '../config.js';
import { hashPassword, hashToken, randomToken, SecretBox, verifyPassword } from './crypto.js';

export type UserRole = 'admin' | 'user';

export interface User {
  id: number;
  username: string;
  role: UserRole;
  /** Web UI language chosen by the user: '' (automatic), 'en' or 'fr'. */
  lang: string;
  /** An inactive user can neither sign in nor use existing connections. */
  active: boolean;
  created_at: number;
}

export interface MailAccountSettings {
  imap: ImapSettings;
  smtp?: SmtpSettings;
  access: AccessLevel;
}

export interface MailAccount {
  id: number;
  name: string;
  settings: MailAccountSettings;
}

export interface AuthRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  resource: string;
}

export interface AuthCode extends AuthRequest {
  userId: number;
}

export type ServerAddress = Pick<ImapSettings, 'host' | 'port' | 'secure'>;

export function sameServer(a: ServerAddress, b: ServerAddress): boolean {
  return a.host === b.host && a.port === b.port && a.secure === b.secure;
}

/** Whether the new settings still mean the stored mailbox on the servers it was entered for. */
export function sameMailbox(stored: MailAccountSettings, next: { imap: ServerAddress & { user: string }; smtp?: ServerAddress }): boolean {
  return (
    stored.imap.user === next.imap.user &&
    sameServer(stored.imap, next.imap) &&
    (!next.smtp || (stored.smtp !== undefined && sameServer(stored.smtp, next.smtp)))
  );
}

export interface Grant {
  id: number;
  user_id: number;
  client_id: string;
  scopes: string[];
  resource: string;
  created_at: number;
  last_used_at: number | null;
}

export interface TokenRecord {
  grant: Grant;
  expiresAt: number;
}

/** Complete state of a user as set by `mcp-imap manage`. */
export interface ManagedUserState {
  username: string;
  /** Omitted: the stored password stays. */
  password?: string;
  active: boolean;
  accounts: { name: string; settings: MailAccountSettings }[];
}

export const MIN_PASSWORD_LENGTH = 10;

function validUsername(username: string): string {
  const name = username.trim();
  if (!/^[A-Za-z0-9._@+-]{2,100}$/.test(name)) {
    throw new Error('Username must be 2-100 characters: letters, digits and . _ @ + -');
  }
  return name;
}

const now = () => Math.floor(Date.now() / 1000);

// AUTOINCREMENT: the id of a removed connection is never given to another one.
const GRANT_COLUMNS = `(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
)`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  lang TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_accounts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, name)
);
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_requests (
  id_hash TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_codes (
  code_hash TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS grants ${GRANT_COLUMNS};
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tokens_grant ON tokens(grant_id);
CREATE TABLE IF NOT EXISTS web_sessions (
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
`;

type Row = Record<string, unknown>;

export class Store {
  readonly db: DatabaseSync;
  private readonly box?: SecretBox;

  constructor(path: string, secretKey?: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // The timeout comes first: another process may be starting at the same moment.
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    this.useWal();
    this.db.exec(SCHEMA);
    // Databases created by earlier versions lack these columns.
    this.addColumn('users', 'role', "TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user'))");
    this.addColumn('users', 'lang', "TEXT NOT NULL DEFAULT ''");
    this.addColumn('users', 'active', 'INTEGER NOT NULL DEFAULT 1');
    // Existing accounts all get 0 and so keep the order in which they were added.
    this.addColumn('mail_accounts', 'position', 'INTEGER NOT NULL DEFAULT 0');
    this.keepGrantIdsUnique();
    if (secretKey) this.box = new SecretBox(secretKey);
  }

  /** SQLite does not apply the busy timeout when two processes switch a new database to WAL at once. */
  private useWal(): void {
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        this.db.exec('PRAGMA journal_mode = WAL');
        return;
      } catch (err) {
        const SQLITE_BUSY = 5;
        if ((err as { errcode?: number }).errcode !== SQLITE_BUSY || Date.now() >= deadline) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  }

  /** Adds a column unless the table has it. */
  private addColumn(table: string, column: string, definition: string): void {
    const missing = () => !(this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
    if (!missing()) return;
    this.tx(() => {
      // Another process may have been faster.
      if (missing()) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    });
  }

  /** Rebuilds the grants table of earlier versions, which reused ids: SQLite cannot add AUTOINCREMENT to a table. */
  private keepGrantIdsUnique(): void {
    const reusesIds = () =>
      !(this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'grants'").get() as { sql: string }).sql.includes('AUTOINCREMENT');
    if (!reusesIds()) return;
    // Dropping the old table would otherwise delete all tokens. The pragma has no effect inside a transaction.
    this.db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.tx(() => {
        // Another process may have been faster.
        if (!reusesIds()) return;
        this.db.exec(`
          CREATE TABLE grants_new ${GRANT_COLUMNS};
          INSERT INTO grants_new (id, user_id, client_id, scopes, resource, created_at, last_used_at)
            SELECT id, user_id, client_id, scopes, resource, created_at, last_used_at FROM grants;
          DROP TABLE grants;
          ALTER TABLE grants_new RENAME TO grants;
        `);
      });
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON');
    }
  }

  close(): void {
    this.db.close();
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Removes expired rows. */
  cleanup(): void {
    const t = now();
    this.db.prepare('DELETE FROM auth_requests WHERE expires_at < ?').run(t);
    this.db.prepare('DELETE FROM auth_codes WHERE expires_at < ?').run(t);
    this.db.prepare('DELETE FROM tokens WHERE expires_at < ?').run(t);
    this.db.prepare('DELETE FROM web_sessions WHERE expires_at < ?').run(t);
    // Grants without any remaining token are dead.
    this.db.prepare('DELETE FROM grants WHERE id NOT IN (SELECT DISTINCT grant_id FROM tokens)').run();
  }

  // ---- users -------------------------------------------------------------------------------

  private userFromRow(row: Row): User {
    return {
      id: Number(row.id),
      username: String(row.username),
      role: row.role === 'admin' ? 'admin' : 'user',
      lang: String(row.lang),
      active: Number(row.active) !== 0,
      created_at: Number(row.created_at),
    };
  }

  async createUser(username: string, password: string, role: UserRole = 'user'): Promise<User> {
    const name = validUsername(username);
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    }
    if (this.findUser(name)) throw new Error(`User "${name}" already exists.`);
    const hash = await hashPassword(password);
    try {
      // The insert is atomic: concurrent first-user creations cannot both see an empty database.
      return this.tx(() => {
        // The first user ever created becomes the administrator, no matter who creates it.
        const effectiveRole: UserRole = this.countUsers() === 0 ? 'admin' : role;
        const result = this.db
          .prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)')
          .run(name, hash, effectiveRole, now());
        return this.getUser(Number(result.lastInsertRowid))!;
      });
    } catch (err) {
      if (String((err as Error).message).includes('UNIQUE')) throw new Error(`User "${name}" already exists.`);
      throw err;
    }
  }

  findUser(username: string): User | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE username = ?').get(username.trim()) as Row | undefined;
    return row ? this.userFromRow(row) : undefined;
  }

  getUser(id: number): User | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
    return row ? this.userFromRow(row) : undefined;
  }

  listUsers(): User[] {
    return (this.db.prepare('SELECT * FROM users ORDER BY username').all() as Row[]).map((row) => this.userFromRow(row));
  }

  /** Per-user web UI language: '' (automatic), 'en' or 'fr'. */
  setUserLang(userId: number, lang: string): void {
    if (this.getUser(userId)) this.db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(lang, userId);
  }

  countUsers(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as Row).n);
  }

  /** Administrators who can sign in. */
  countAdmins(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get() as Row).n);
  }

  setUserRole(userId: number, role: UserRole): void {
    const user = this.getUser(userId);
    if (!user) throw new Error('User not found.');
    if (role === 'admin' && !user.active) throw new Error('A deactivated user cannot become an administrator.');
    if (user.role === 'admin' && user.active && role !== 'admin' && this.countAdmins() === 1) {
      throw new Error('The last administrator cannot be demoted.');
    }
    this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
  }

  async authenticate(username: string, password: string): Promise<User | undefined> {
    const row = this.db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get(username.trim()) as
      | { id: number; password_hash: string }
      | undefined;
    // Verify against a dummy hash for unknown users to keep the timing similar.
    const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
    const user = row && ok ? this.getUser(row.id) : undefined;
    return user?.active ? user : undefined;
  }

  async setPassword(userId: number, password: string): Promise<void> {
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    }
    const hash = await hashPassword(password);
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
  }

  /**
   * Brings a user and the mail accounts to the given state, or creates the user; all or nothing.
   * The accounts keep the order in which they are given.
   * A new password disconnects all applications and web sessions of the user.
   */
  async saveManagedUser(userId: number | undefined, state: ManagedUserState): Promise<number> {
    const name = validUsername(state.username);
    if (state.password !== undefined && state.password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    }
    if (userId === undefined && state.password === undefined) throw new Error('A new user needs a password.');
    const hash = state.password === undefined ? undefined : await hashPassword(state.password);
    return this.tx(() => {
      const taken = this.findUser(name);
      if (taken && taken.id !== userId) throw new Error(`User "${name}" already exists.`);
      let id = userId;
      if (id === undefined) {
        // The first user becomes the administrator, and administrators are not managed this way.
        if (this.countUsers() === 0) throw new Error('Create the administrator first.');
        const result = this.db
          .prepare("INSERT INTO users (username, password_hash, role, active, created_at) VALUES (?, ?, 'user', ?, ?)")
          .run(name, hash!, state.active ? 1 : 0, now());
        id = Number(result.lastInsertRowid);
      } else {
        const result = this.db
          // The user may have become an administrator while the mail passwords were checked.
          .prepare("UPDATE users SET username = ?, active = ? WHERE id = ? AND role = 'user'")
          .run(name, state.active ? 1 : 0, id);
        if (result.changes === 0) throw new Error('User not found.');
        if (hash) {
          this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id);
          this.disconnectUser(id);
        }
      }
      const kept = state.accounts.map((a) => a.name);
      const existing = this.listMailAccounts(id);
      for (const account of existing) if (!kept.includes(account.name)) this.deleteMailAccount(id, account.id);
      state.accounts.forEach((account, index) => {
        const accountId = this.saveMailAccount(id, existing.find((e) => e.name === account.name)?.id, account.name, account.settings);
        this.db.prepare('UPDATE mail_accounts SET position = ? WHERE id = ?').run(index + 1, accountId);
      });
      return id;
    });
  }

  /** Changes only the senders, in one step, so that it never undoes another change to the same accounts. */
  setSenders(userId: number, accounts: ({ name: string } & Pick<SmtpSettings, 'from' | 'senders' | 'senderDomains'>)[]): void {
    this.tx(() => {
      const existing = this.listMailAccounts(userId);
      for (const { name, ...senders } of accounts) {
        const account = existing.find((e) => e.name === name);
        if (!account?.settings.smtp) continue;
        this.saveMailAccount(userId, account.id, name, { ...account.settings, smtp: { ...account.settings.smtp, ...senders } });
      }
    });
  }

  setUsersActive(userIds: number[], active: boolean): void {
    this.tx(() => {
      for (const id of userIds) this.db.prepare("UPDATE users SET active = ? WHERE id = ? AND role = 'user'").run(active ? 1 : 0, id);
    });
  }

  deleteUsers(userIds: number[]): void {
    this.tx(() => {
      for (const id of userIds) this.deleteUser(id);
    });
  }

  deleteUser(userId: number): void {
    const user = this.getUser(userId);
    if (user?.role === 'admin' && user.active && this.countAdmins() === 1) {
      throw new Error('The last administrator cannot be deleted.');
    }
    this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }

  // ---- settings ------------------------------------------------------------------------------

  getSetting(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  // ---- mail accounts -----------------------------------------------------------------------

  private secretBox(): SecretBox {
    if (!this.box) throw new Error('Secret key is required to access mail account data.');
    return this.box;
  }

  /** In their order; the first one is the default account. */
  listMailAccounts(userId: number): MailAccount[] {
    const rows = this.db
      .prepare('SELECT id, name, data FROM mail_accounts WHERE user_id = ? ORDER BY position, id')
      .all(userId) as { id: number; name: string; data: string }[];
    return rows.map((row) => {
      const stored = JSON.parse(this.secretBox().decrypt(row.data, `mail_account:${userId}`));
      // Accounts saved before v0.3.1 have a readOnly flag instead of an access level.
      const { readOnly: _legacy, ...settings } = stored;
      return { id: row.id, name: row.name, settings: { ...settings, access: accessLevelOf(stored) } as MailAccountSettings };
    });
  }

  getMailAccount(userId: number, id: number): MailAccount | undefined {
    return this.listMailAccounts(userId).find((a) => a.id === id);
  }

  saveMailAccount(userId: number, id: number | undefined, name: string, settings: MailAccountSettings): number {
    const data = this.secretBox().encrypt(JSON.stringify(settings), `mail_account:${userId}`);
    try {
      if (id === undefined) {
        const result = this.db
          .prepare(
            `INSERT INTO mail_accounts (user_id, name, data, position, created_at, updated_at)
             VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM mail_accounts WHERE user_id = ?), ?, ?)`,
          )
          .run(userId, name, data, userId, now(), now());
        return Number(result.lastInsertRowid);
      }
      const result = this.db
        .prepare('UPDATE mail_accounts SET name = ?, data = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(name, data, now(), id, userId);
      if (result.changes === 0) throw new Error('Mail account not found.');
      return id;
    } catch (err) {
      if (String((err as Error).message).includes('UNIQUE')) throw new Error(`An account named "${name}" already exists.`);
      throw err;
    }
  }

  deleteMailAccount(userId: number, id: number): void {
    this.db.prepare('DELETE FROM mail_accounts WHERE id = ? AND user_id = ?').run(id, userId);
  }

  accountConfigs(userId: number): AccountConfig[] {
    return this.listMailAccounts(userId).map((a) => ({ name: a.name, ...a.settings }));
  }

  // ---- OAuth clients -----------------------------------------------------------------------

  getClient(clientId: string): OAuthClientInformationFull | undefined {
    const row = this.db.prepare('SELECT data FROM oauth_clients WHERE client_id = ?').get(clientId) as
      | { data: string }
      | undefined;
    return row ? (JSON.parse(row.data) as OAuthClientInformationFull) : undefined;
  }

  saveClient(client: OAuthClientInformationFull): void {
    this.db
      .prepare('INSERT OR REPLACE INTO oauth_clients (client_id, data, created_at) VALUES (?, ?, ?)')
      .run(client.client_id, JSON.stringify(client), now());
  }

  // ---- authorization requests & codes -------------------------------------------------------

  createAuthRequest(request: AuthRequest, ttl = 600): string {
    const id = randomToken(24);
    this.db
      .prepare('INSERT INTO auth_requests (id_hash, data, expires_at) VALUES (?, ?, ?)')
      .run(hashToken(id), JSON.stringify(request), now() + ttl);
    return id;
  }

  getAuthRequest(id: string): AuthRequest | undefined {
    const row = this.db
      .prepare('SELECT data FROM auth_requests WHERE id_hash = ? AND expires_at >= ?')
      .get(hashToken(id), now()) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as AuthRequest) : undefined;
  }

  deleteAuthRequest(id: string): void {
    this.db.prepare('DELETE FROM auth_requests WHERE id_hash = ?').run(hashToken(id));
  }

  createAuthCode(code: AuthCode, ttl = 300): string {
    const value = randomToken(32);
    this.db
      .prepare('INSERT INTO auth_codes (code_hash, data, expires_at) VALUES (?, ?, ?)')
      .run(hashToken(value), JSON.stringify(code), now() + ttl);
    return value;
  }

  getAuthCode(code: string): AuthCode | undefined {
    const row = this.db
      .prepare('SELECT data FROM auth_codes WHERE code_hash = ? AND expires_at >= ?')
      .get(hashToken(code), now()) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as AuthCode) : undefined;
  }

  /** Returns and deletes the code atomically, so a code can only be redeemed once. */
  consumeAuthCode(code: string): AuthCode | undefined {
    return this.tx(() => {
      const found = this.getAuthCode(code);
      if (found) this.db.prepare('DELETE FROM auth_codes WHERE code_hash = ?').run(hashToken(code));
      return found;
    });
  }

  // ---- grants & tokens ---------------------------------------------------------------------

  createGrant(userId: number, clientId: string, scopes: string[], resource: string): number {
    const result = this.db
      .prepare('INSERT INTO grants (user_id, client_id, scopes, resource, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, clientId, scopes.join(' '), resource, now());
    return Number(result.lastInsertRowid);
  }

  private grantFromRow(row: Row): Grant {
    return {
      id: Number(row.id),
      user_id: Number(row.user_id),
      client_id: String(row.client_id),
      scopes: String(row.scopes).split(' ').filter(Boolean),
      resource: String(row.resource),
      created_at: Number(row.created_at),
      last_used_at: row.last_used_at === null ? null : Number(row.last_used_at),
    };
  }

  issueTokens(grantId: number, accessTtl: number, refreshTtl: number) {
    const access = randomToken(32);
    const refresh = randomToken(32);
    const insert = this.db.prepare('INSERT INTO tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, ?, ?)');
    this.tx(() => {
      insert.run(hashToken(access), grantId, 'access', now() + accessTtl);
      insert.run(hashToken(refresh), grantId, 'refresh', now() + refreshTtl);
    });
    return { access, refresh };
  }

  findToken(token: string, kind: 'access' | 'refresh'): TokenRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT g.*, t.expires_at AS token_expires_at FROM tokens t JOIN grants g ON g.id = t.grant_id
         JOIN users u ON u.id = g.user_id AND u.active = 1
         WHERE t.token_hash = ? AND t.kind = ? AND t.expires_at >= ?`,
      )
      .get(hashToken(token), kind, now()) as Row | undefined;
    if (!row) return undefined;
    return { grant: this.grantFromRow(row), expiresAt: Number(row.token_expires_at) };
  }

  /** Atomically deletes a refresh token; returns false if it was already used (rotation). */
  consumeRefreshToken(token: string): boolean {
    const result = this.db.prepare("DELETE FROM tokens WHERE token_hash = ? AND kind = 'refresh'").run(hashToken(token));
    return result.changes > 0;
  }

  touchGrant(grantId: number, scopes?: string[]): void {
    if (scopes) {
      this.db.prepare('UPDATE grants SET last_used_at = ?, scopes = ? WHERE id = ?').run(now(), scopes.join(' '), grantId);
    } else {
      this.db.prepare('UPDATE grants SET last_used_at = ? WHERE id = ?').run(now(), grantId);
    }
  }

  /** Revokes the grant that a token belongs to (all its access and refresh tokens). */
  revokeByToken(token: string, clientId: string): void {
    const row = this.db
      .prepare('SELECT g.id FROM tokens t JOIN grants g ON g.id = t.grant_id WHERE t.token_hash = ? AND g.client_id = ?')
      .get(hashToken(token), clientId) as { id: number } | undefined;
    if (row) this.db.prepare('DELETE FROM grants WHERE id = ?').run(row.id);
  }

  listGrants(userId: number): (Grant & { client_name?: string })[] {
    const rows = this.db
      .prepare(
        `SELECT g.*, c.data AS client_data FROM grants g LEFT JOIN oauth_clients c ON c.client_id = g.client_id
         WHERE g.user_id = ? AND EXISTS (SELECT 1 FROM tokens t WHERE t.grant_id = g.id AND t.expires_at >= ?)
         ORDER BY g.created_at DESC, g.id DESC`,
      )
      .all(userId, now()) as Row[];
    return rows.map((row) => ({
      ...this.grantFromRow(row),
      client_name: row.client_data ? (JSON.parse(String(row.client_data)) as OAuthClientInformationFull).client_name : undefined,
    }));
  }

  /** Scopes of the newest connection this user has with this application, if one is left. */
  lastScopes(userId: number, clientId: string): string[] | undefined {
    const row = this.db
      .prepare('SELECT scopes FROM grants WHERE user_id = ? AND client_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
      .get(userId, clientId) as Row | undefined;
    return row ? String(row.scopes).split(' ').filter(Boolean) : undefined;
  }

  deleteGrant(userId: number, grantId: number): void {
    this.db.prepare('DELETE FROM grants WHERE id = ? AND user_id = ?').run(grantId, userId);
  }

  /** Disconnects all applications of a user, including connections that are just being authorized. */
  deleteGrantsOfUser(userId: number): void {
    this.tx(() => this.deleteGrantRows(userId));
  }

  private deleteGrantRows(userId: number): void {
    this.db.prepare('DELETE FROM grants WHERE user_id = ?').run(userId);
    this.db.prepare("DELETE FROM auth_codes WHERE json_extract(data, '$.userId') = ?").run(userId);
  }

  /** Part of a surrounding transaction: ends all connections and web sessions of a user. */
  private disconnectUser(userId: number): void {
    this.deleteGrantRows(userId);
    this.deleteSessionsOfUser(userId);
  }

  // ---- web sessions ------------------------------------------------------------------------

  createSession(userId: number, ttl = 7 * 24 * 3600): string {
    const id = randomToken(32);
    this.db
      .prepare('INSERT INTO web_sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(hashToken(id), userId, now() + ttl);
    return id;
  }

  sessionUser(id: string): User | undefined {
    const row = this.db
      .prepare('SELECT user_id FROM web_sessions WHERE id_hash = ? AND expires_at >= ?')
      .get(hashToken(id), now()) as { user_id: number } | undefined;
    const user = row ? this.getUser(row.user_id) : undefined;
    return user?.active ? user : undefined;
  }

  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM web_sessions WHERE id_hash = ?').run(hashToken(id));
  }

  deleteSessionsOfUser(userId: number, exceptId?: string): void {
    this.db
      .prepare('DELETE FROM web_sessions WHERE user_id = ? AND id_hash != ?')
      .run(userId, exceptId ? hashToken(exceptId) : '');
  }
}

// scrypt hash of a random password, used to equalize timing for unknown users.
const DUMMY_HASH =
  'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64, 1).toString('base64');
