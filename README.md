# mcp-imap

A [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server that gives AI assistants such as Claude access to IMAP mailboxes.

It runs in two ways:

- **Local (stdio)** – single user, accounts from environment variables or a JSON file. Ideal for Claude Desktop / Claude Code on your own machine.
- **Remote (Streamable HTTP over HTTPS)** – multi-user server with a built-in **OAuth 2.1** authorization server, login page and a small backend where every user stores their own (encrypted) mail accounts. Can be added to Claude as a custom connector.

In both cases the server is started in one of two modes:

| Mode | Flag | What is possible |
| --- | --- | --- |
| **Read-only** (default) | `--read-only` | List mailboxes, list/search/read messages, download attachments. Mailboxes are opened with `EXAMINE`, so the server cannot change anything — not even the `\Seen` flag. Write tools are not registered at all. |
| **Read-write** | `--read-write` | Everything above, plus: set/clear flags (read, flagged, …), move, copy and delete messages, create/rename/delete mailboxes, save drafts and send email via SMTP. |

Read-write access can be narrowed further:

| Level | stdio flags | HTTP scopes |
| --- | --- | --- |
| Read only | `--read-only` | `mail:read` |
| Organize – everything except deleting, no sending | `--read-write --no-delete --no-send` | `mail:organize` |
| Organize + send, no deleting | `--read-write --no-delete` | `mail:organize mail:send` |
| Full | `--read-write` | `mail:organize mail:delete mail:send` |

Without delete permission, `delete_messages` and `delete_mailbox` do not exist and moving messages into Trash is refused. Moves are always done as a **verified copy**: the messages are copied, every copy is checked in the destination (same size and Message-ID), and only then exactly those originals are removed (`UID EXPUNGE`). Originals whose copy cannot be verified are kept.

Every change (flags, copy, move, delete, folder changes, drafts, sent mail) is recorded as a message in the **`MCP Log`** folder of the affected mailbox – time, action, the application that triggered it, folders and the date/sender/subject of the affected messages. The folder is created automatically, can be read through the tools but never modified, renamed or deleted by them. Set `MCP_IMAP_LOG_FOLDER` to another name, or to `off` to disable it.

Features:

- Multiple accounts (via a JSON config file), each can additionally be locked to read-only
- Reading never marks messages as read (`BODY.PEEK`/`EXAMINE`)
- HTML-only emails are converted to plain text
- Attachments are returned as text, image or base64 resource, with a configurable size limit
- Threaded replies (`In-Reply-To` / `References`), drafts and sending with a copy in the Sent folder
- Passwords can be referenced from environment variables instead of being stored in files
- Uses [ImapFlow](https://github.com/postalsys/imapflow) and [Nodemailer](https://nodemailer.com)

## Requirements

- Node.js 22.13 or newer (the HTTP server uses the built-in `node:sqlite`)
- An IMAP account (for many providers, e.g. Gmail, iCloud, Outlook, you need an **app password**)

## Installation

```bash
git clone https://github.com/unikinCK/mcp-imap.git
cd mcp-imap
npm install        # also builds the project (dist/)
```

Or run it directly from GitHub without cloning:

```bash
npx -y github:unikinCK/mcp-imap --help
```

## Configuration (stdio)

### Single account via environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `IMAP_HOST` | – | IMAP server host (required) |
| `IMAP_PORT` | `993` (`143` if not secure) | IMAP port |
| `IMAP_SECURE` | `true` | Use implicit TLS. With `false`, STARTTLS is used if the server offers it |
| `IMAP_USER` | – | Login name (required) |
| `IMAP_PASSWORD` | – | Password / app password (required) |
| `IMAP_TLS_REJECT_UNAUTHORIZED` | `true` | Set to `false` to accept self-signed certificates |
| `IMAP_ACCOUNT_NAME` | `default` | Name of the account as shown to the model |
| `SMTP_HOST` | – | SMTP server; enables `send_email` in read-write mode |
| `SMTP_PORT` | `465` (`587` if not secure) | SMTP port |
| `SMTP_SECURE` | `true` | Use implicit TLS |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | value of `IMAP_TLS_REJECT_UNAUTHORIZED` | Set to `false` to accept a self-signed certificate of the SMTP server, or to `true` to check it although the IMAP check is off |
| `SMTP_USER` / `SMTP_PASSWORD` | IMAP credentials | SMTP credentials |
| `SMTP_FROM` | SMTP user | From address, e.g. `Jane Doe <jane@example.com>` |
| `SMTP_SAVE_TO_SENT` | `true` | Append sent messages to the Sent mailbox (set to `false` for Gmail, which does this itself) |

General settings:

| Variable | Default | Description |
| --- | --- | --- |
| `MCP_IMAP_MODE` | `read-only` | `read-only` or `read-write` (CLI flags take precedence) |
| `MCP_IMAP_CONFIG` | – | Path to a JSON account file (same as `--config`) |
| `MCP_IMAP_ALLOW_SEND` | `true` | Set to `false` to hide `send_email` in read-write mode (same as `--no-send`) |
| `MCP_IMAP_ALLOW_DELETE` | `true` | Set to `false` to disallow deleting messages and folders (same as `--no-delete`) |
| `MCP_IMAP_LOG_FOLDER` | `MCP Log` | Folder for the audit log of all changes; `off` disables it |
| `MCP_IMAP_NOTES_FOLDER` | `MCP Notes` | Folder for the [mailbox notes](#mailbox-notes-and-instance-guide); `off` disables them |
| `MCP_IMAP_SIGNATURES_FOLDER` | – | Folder with the [signatures](#signatures) of each mailbox, e.g. `Configuration/Signatures`. Not set: signatures are off |
| `MCP_IMAP_SKILL_FILE` | – | Markdown file with instructions for this instance, appended to `get_skill` |
| `MCP_IMAP_MAX_BODY_CHARS` | `50000` | Default maximum length of a returned message body |
| `MCP_IMAP_MAX_ATTACHMENT_BYTES` | `10485760` | Maximum attachment size returned by `get_attachment` |
| `MCP_IMAP_MAX_BASE64_BYTES` | `1048576` | Largest file `get_attachment` returns with `format: "base64"` |
| `MCP_IMAP_DOWNLOAD_DIR` | – | Enables `save_attachment`, which writes attachments into this local directory (stdio only) |

Settings for reading attachments as text (stdio and HTTP):

| Variable | Default | Description |
| --- | --- | --- |
| `MCP_IMAP_EXTRACT_TIMEOUT` | `30` | Seconds one PDF / Word / Excel file may take to parse |
| `MCP_IMAP_EXTRACT_MEMORY_MB` | `512` | Heap limit of the extraction worker (protects against decompression bombs) |
| `MCP_IMAP_OCR` | `auto` | OCR for scanned PDFs and images when the optional packages are installed; `off` disables it |
| `MCP_IMAP_OCR_LANGS` | `deu+eng` | Tesseract languages. German and English are bundled; other languages are downloaded from the tesseract.js CDN unless `MCP_IMAP_OCR_LANG_PATH` is set |
| `MCP_IMAP_OCR_LANG_PATH` | – | Directory or URL with `<lang>.traineddata.gz` files |
| `MCP_IMAP_OCR_MAX_PAGES` | `10` | Scanned pages OCR'd per call (request more with `pages`) |
| `MCP_IMAP_OCR_TIMEOUT` | `180` | Seconds one OCR run may take |
| `MCP_IMAP_RENDER_MAX_PAGES` | `5` | PDF pages rendered per call with `format: "images"` |

### Multiple accounts via config file

```bash
mcp-imap --config ./accounts.json --read-write
```

See [`examples/accounts.example.json`](examples/accounts.example.json):

```json
{
  "accounts": [
    {
      "name": "work",
      "imap": { "host": "imap.example.com", "user": "jane@example.com", "passwordEnv": "WORK_MAIL_PASSWORD" },
      "smtp": { "host": "smtp.example.com", "from": "Jane Doe <jane@example.com>" }
    },
    {
      "name": "private",
      "readOnly": true,
      "imap": { "host": "imap.mailbox.org", "user": "jane@mailbox.org", "passwordEnv": "PRIVATE_MAIL_PASSWORD" }
    }
  ]
}
```

Each `imap`/`smtp` block accepts `host`, `port`, `secure`, `user`, `password` or `passwordEnv`, and `tlsRejectUnauthorized`. `smtp` additionally accepts `from`, `senders`, `senderDomains` and `saveToSent`.

`from` is the default sender. An account that may send as somebody else as well lists the further senders in `senders`, and domains below which it may use every address in `senderDomains` (the exact domain, without its subdomains):

```json
"smtp": {
  "host": "smtp.example.com",
  "from": "Jane Doe <jane@example.com>",
  "senders": ["Example Shop <shop@example.com>"],
  "senderDomains": ["orders.example.com"]
}
```

Each account can have an `access` level as upper limit, independent of the server mode: `read`, `organize` (flags, copy, verified move, folders, drafts – no delete, no send), `organize-send` (plus sending) or `full` (default). The older `"readOnly": true` is still accepted and means `read`.

## Local usage with Claude (stdio)

### Claude Code

```bash
# read-only
claude mcp add imap -e IMAP_HOST=imap.example.com -e IMAP_USER=jane@example.com -e IMAP_PASSWORD=app-password \
  -- npx -y github:unikinCK/mcp-imap --read-only

# read-write including sending
claude mcp add imap-rw -e IMAP_HOST=imap.example.com -e IMAP_USER=jane@example.com -e IMAP_PASSWORD=app-password \
  -e SMTP_HOST=smtp.example.com -- npx -y github:unikinCK/mcp-imap --read-write
```

### Claude Desktop

Add to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "imap": {
      "command": "npx",
      "args": ["-y", "github:unikinCK/mcp-imap", "--read-only"],
      "env": {
        "IMAP_HOST": "imap.example.com",
        "IMAP_USER": "jane@example.com",
        "IMAP_PASSWORD": "app-password"
      }
    }
  }
}
```

If you cloned the repository, use `"command": "node"` and `"args": ["/path/to/mcp-imap/dist/index.js", "--read-write"]` instead.

A common setup is to register the server twice — once read-only for everyday use and once read-write, enabled only when needed.

## Remote server: Streamable HTTP with OAuth

`mcp-imap serve` starts an HTTP(S) server with

- `POST /mcp` – the MCP endpoint (Streamable HTTP, stateless), protected by OAuth bearer tokens
- an OAuth 2.1 authorization server: metadata (`/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/mcp`), dynamic client registration (`/register`), `/authorize` with PKCE (S256), `/token` with refresh token rotation, `/revoke`
- a web UI: login, consent screen, management of mail accounts, connected applications, password and UI language (English and French; each user picks a language in the account page, `MCP_IMAP_LANG` sets the default). Other languages can be added as dictionaries in [`src/http/i18n.ts`](src/http/i18n.ts)
- a first-run setup page (`/setup`) to create the **administrator** account while the database has no user, protected by a one-time code from the server log
- an admin area (`/admin`) for administrators: open and close self-registration, create users, reset passwords, promote or demote administrators

```
MCP client ──(1) POST /mcp → 401 + resource metadata
           ──(2) register client, open /authorize in the browser
User       ──(3) logs in, chooses permissions on the consent screen
MCP client ──(4) exchanges code for tokens, calls POST /mcp with Bearer token
Server     ──(5) loads the user's encrypted mail accounts, talks IMAP/SMTP
```

### Permissions (OAuth scopes)

| Scope | Grants |
| --- | --- |
| `mail:read` | All read tools (always granted) |
| `mail:organize` | Flag, copy, verified move, create/rename folders, drafts, reply and forward drafts – nothing is deleted |
| `mail:delete` | `delete_messages`, `delete_mailbox` (implies `mail:organize`) |
| `mail:send` | `send_email` (implies `mail:organize`) |
| `mail:write` | Legacy scope from v0.2.0, still accepted: `mail:organize` + `mail:delete` |

The user decides on the consent screen which permissions an application gets – read-only is the default, and every permission can be ticked separately (e.g. organize without delete and without send). When an application that is still listed under *Connected applications* connects again, the permissions of its newest connection are preselected. The server mode is the upper limit: with `serve --read-only` only `mail:read` can be granted.

In addition, every **mail account** has its own permission level in the web UI (*Read only*, *Organize*, *Organize + send*, *Full access*), chosen when adding it and changeable with *Edit*. An application can never do more than both its granted scopes and the account level allow. An application connected with `mail:read` only is told that it is read-only because of its connection, not because of the server mode (in the server instructions, `get_skill` and `modeReason` of `list_accounts`). Accounts created before v0.3.1 keep full access until you change them; to change what an already connected app may do, revoke it under *Connected applications* and connect it again.

### Quick start (local test)

```bash
npm install
export MCP_IMAP_SECRET_KEY="$(openssl rand -base64 32)"   # keep this value! it encrypts stored mail passwords
node dist/index.js serve --read-write                     # http://localhost:3000
```

Open http://localhost:3000 and create the administrator account with the setup code that the server printed to its log. Then add a mail account and click **Test**. Then connect a client to `http://localhost:3000/mcp`, for example with the MCP Inspector (`npx @modelcontextprotocol/inspector`).

### Production with HTTPS

OAuth requires HTTPS for everything except `localhost`. Two options:

**a) Docker Compose with Caddy (automatic Let's Encrypt certificates)** – see [`deploy/`](deploy):

```bash
cd deploy
cp .env.example .env        # set MCP_DOMAIN, MCP_IMAP_SECRET_KEY, MCP_IMAP_MODE
docker compose up -d
docker compose exec mcp-imap node dist/index.js user add alice
```

The first user becomes the administrator. Instead of the CLI you can also open `https://<your domain>/` and create the account there; the setup page asks for the code from `docker compose logs mcp-imap`.

**b) Native TLS** with your own certificate:

```bash
MCP_IMAP_PUBLIC_URL=https://mail-mcp.example.com \
MCP_IMAP_TLS_CERT=/etc/ssl/mail-mcp/fullchain.pem \
MCP_IMAP_TLS_KEY=/etc/ssl/mail-mcp/privkey.pem \
MCP_IMAP_HTTP_HOST=0.0.0.0 MCP_IMAP_HTTP_PORT=443 \
MCP_IMAP_SECRET_KEY=... \
node dist/index.js serve --read-write
```

Behind another reverse proxy (nginx, Traefik, …) set `MCP_IMAP_TRUST_PROXY=true` and make sure the proxy does not buffer responses (Server-Sent Events).

### Connect Claude

In Claude (Settings → Connectors → *Add custom connector*) enter `https://mail-mcp.example.com/mcp`. Claude registers itself, opens the login page, and after you approve the consent screen the mail tools are available. In Claude Code:

```bash
claude mcp add --transport http imap https://mail-mcp.example.com/mcp
```

then run `/mcp` in Claude Code to authenticate.

### HTTP server configuration

| Variable | Default | Description |
| --- | --- | --- |
| `MCP_IMAP_PUBLIC_URL` | `http://localhost:<port>` | External base URL as seen by clients (must be `https://` unless localhost). Used as OAuth issuer |
| `MCP_IMAP_SECRET_KEY` | – | **Required.** ≥ 32 characters. Encrypts stored mail credentials (AES-256-GCM). Losing it makes stored accounts unreadable |
| `MCP_IMAP_HTTP_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker) |
| `MCP_IMAP_HTTP_PORT` | `3000` | Port |
| `MCP_IMAP_TLS_CERT` / `MCP_IMAP_TLS_KEY` | – | PEM files to serve HTTPS directly |
| `MCP_IMAP_DB` | `./data/mcp-imap.db` | SQLite database |
| `MCP_IMAP_ALLOW_REGISTRATION` | – | Self-registration on `/signup`. Not set: closed until an administrator opens it in the admin area; `true`: open until an administrator closes it; `false`: always closed, the admin area cannot change it |
| `MCP_IMAP_ACCOUNT_SELF_SERVICE` | `true` | `false`: only administrators can open `/account`. All other users can sign in and connect an application, but not change their mail accounts, permission levels, connections or password; whoever runs the server does that for them |
| `MCP_IMAP_LANG` | `auto` | Default language of the web UI (login, consent, account pages): `en`, `fr` or `auto` – with `auto` each request follows the browser's `Accept-Language`, falling back to English. Every user can also pick a language in the account page, overriding this |
| `MCP_IMAP_TRUST_PROXY` | `false` | Trust `X-Forwarded-*` from one reverse proxy |
| `MCP_IMAP_ACCESS_TOKEN_TTL` | `3600` | Access token lifetime in seconds |
| `MCP_IMAP_REFRESH_TOKEN_TTL` | `2592000` | Refresh token lifetime in seconds (30 days) |
| `MCP_IMAP_DOWNLOAD_LINKS` | `true` | Signed download links for attachments (`/attachments/<token>`), see [Attachments](#attachments) |
| `MCP_IMAP_DOWNLOAD_TTL` | `600` | Validity of a download link in seconds |
| `MCP_IMAP_MODE`, `MCP_IMAP_ALLOW_SEND`, `MCP_IMAP_ALLOW_DELETE`, `MCP_IMAP_LOG_FOLDER`, `MCP_IMAP_NOTES_FOLDER`, `MCP_IMAP_SIGNATURES_FOLDER`, `MCP_IMAP_SKILL_FILE`, `MCP_IMAP_MAX_*`, `MCP_IMAP_EXTRACT_*`, `MCP_IMAP_OCR*`, `MCP_IMAP_RENDER_MAX_PAGES` | | Same as for stdio |

### User management

Users are managed in the web UI under **Administration** (visible to administrators only): open and close self-registration, create users, reset their passwords, promote or demote administrators. The last administrator cannot be deleted or demoted.

- **First administrator:** the first account becomes the administrator. Create it with `user add`, or on the setup page with the code from the server log. The code is new after every restart and is no longer valid once a user exists.
- **Existing installations:** after an update, all users are regular users. Promote one with `user role <username> admin`.
- **Administrators can get access to every mail account on the server**, because they can set a new password for any user and then sign in as that user. Only promote people you trust with that.
- **Resetting a password** signs the user out of the web UI. Connected applications keep their access unless you tick *Also disconnect all applications of this user*.

The CLI works without a running server (useful for scripts and recovery):

```bash
mcp-imap user add <username>       # password is prompted (or read from stdin when piped)
mcp-imap user role <username> <admin|user>
mcp-imap user passwd <username>
mcp-imap user delete <username>    # also deletes mail accounts and revokes all tokens
mcp-imap user list
```

The commands use `MCP_IMAP_DB`; they do not need the secret key.

Another program on the same machine, such as your own administration, can manage users together with their mail accounts. `mcp-imap manage` reads one JSON request from stdin and prints one JSON response; it takes no arguments, so a `sudo` rule can allow exactly this command. It needs `MCP_IMAP_DB` and `MCP_IMAP_SECRET_KEY`.

```bash
echo '{"action":"list"}' | mcp-imap manage
echo '{"action":"deactivate","users":["alice"]}' | mcp-imap manage     # also: activate, delete
mcp-imap manage < request.json
```

```json
{
  "action": "save",
  "user": "alice",
  "username": "alice",
  "password": "only to set a new one",
  "active": true,
  "accounts": [
    {
      "name": "work",
      "access": "organize-send",
      "imap": { "host": "imap.example.com", "user": "alice@example.com", "password": "only to set a new one" },
      "smtp": { "host": "smtp.example.com", "from": "Alice <alice@example.com>" }
    }
  ]
}
```

- `list` also returns the `connections` of each user, the connected applications of the account page, newest first: `id`, `application`, `scopes` (what the application may do, e.g. `["mail:read", "mail:organize"]`), `connected_at` and `renewed_at` (Unix seconds, `null` until the first renewal), and no token. An `id` is never given to another connection.
- `save` sets the complete state: accounts that are not listed are removed. The order of the accounts is kept; the first one is used when a tool call names no account. Without `user` it creates a new user; a different `username` renames.
- A password you leave out stays as it is, as long as the mailbox and its servers stay the same. New mail passwords are checked against the IMAP server first; if one is refused, nothing is saved.
- `smtp` signs in with the IMAP user and password. A separate SMTP login set in the web UI stays as long as the mailbox and its servers stay the same, and so does a certificate check that was turned off for a server.
- A new user password disconnects all applications and signs the user out. A deactivated user can neither sign in nor use existing connections.
- A deactivated user cannot become an administrator. The admin area and `mcp-imap user list` show who is deactivated.
- `smtp` also takes `senders` and `sender_domains` (see [Multiple accounts via config file](#multiple-accounts-via-config-file)); if you leave them out, the stored ones stay as long as the mailbox and its servers stay the same.
- `set_senders` changes nothing but the senders of the named accounts: `{"action":"set_senders","user":"alice","accounts":[{"name":"work","from":"Alice <alice@example.com>","senders":[],"sender_domains":["orders.example.com"]}]}`. Accounts that no longer exist or have no SMTP server are skipped.
- Administrators cannot be changed this way, and no response contains a stored password.

### What is stored

| Data | Storage |
| --- | --- |
| User passwords | scrypt hashes |
| Mail account settings incl. IMAP/SMTP passwords | AES-256-GCM encrypted with `MCP_IMAP_SECRET_KEY`, bound to the user |
| Access/refresh tokens, authorization codes, web sessions | SHA-256 hashes only |
| Registered OAuth clients | plain (public metadata) |

## Tools

### Always available (read-only)

| Tool | Description |
| --- | --- |
| `list_accounts` | Configured accounts, server mode (in read-only mode on the HTTP server also the reason as `modeReason`), whether each account is writable / can send, and the senders it may use |
| `list_mailboxes` | All folders with special-use flags, optionally with message and unseen counts |
| `mailbox_status` | Message/unseen counts, UIDNEXT, UIDVALIDITY |
| `list_messages` | Newest messages first with pagination (`limit`, `offset`) |
| `search_messages` | IMAP SEARCH by text, from, to, cc, subject, body, date range, flags, size, keyword, header |
| `get_message` | Headers, decoded body (text / html / both), attachment list with `textAvailable`, `resourceUri` and (HTTP) `downloadUrl` |
| `get_attachment` | An attachment by part id: PDF, Word, Excel, attached e-mails, HTML and text as **plain text**; images, rendered PDF pages, the original file or just links on request (see [Attachments](#attachments)) |
| `save_attachment` | Save attachments of a message as files into `MCP_IMAP_DOWNLOAD_DIR` (stdio, only if configured) |
| `get_skill` | Guide to this instance: mailboxes and their permissions, workflows, rules and the instance instructions (also as resource `mcp-imap://skill` and prompt `mail_assistant`) |
| `get_notes` | Notes of a mailbox: rules on how to handle its messages (optionally only those for one folder) |

### Read-write mode only

| Tool | Description |
| --- | --- |
| `update_flags` | Add/remove flags: `seen`, `flagged`, `answered`, `draft` or custom keywords |
| `move_messages` | Move messages to another mailbox (verified copy, see above) |
| `copy_messages` | Copy messages to another mailbox |
| `delete_messages` | Move to Trash, or delete permanently with `permanent: true` – only with delete permission |
| `create_mailbox` / `rename_mailbox` | Folder management (INBOX and the log folder are protected) |
| `delete_mailbox` | Delete a folder – only with delete permission |
| `save_draft` | Compose a message (optionally as a reply, with attachments) and store it in Drafts |
| `reply_message` | Reply like a mail client: recipient from Reply-To/From, `reply_all` (without your own addresses), `Re:` subject, threading headers, original quoted below (`>` / blockquote, header in English or German), optionally with the original attachments. Saved as draft by default; `send: true` sends it (needs send permission) and flags the original as answered |
| `forward_messages` | Forward one or more messages as a draft in Drafts – inline with all original attachments (incl. inline images) or as `.eml` attachment. Everything is copied on the server, so large PDFs work too |
| `save_note` / `delete_note` | Save, replace (`replace_id`) or delete a note of a mailbox |
| `send_email` | Send via SMTP, store a copy in Sent, flag the original as answered when replying. Only available if SMTP is configured and sending is not disabled |

`save_draft`, `send_email`, `reply_message` and `forward_messages` accept `attach_from_messages` (`[{ mailbox, uid, part? }]`) to reuse attachments of existing messages – copied on the server (max. 25 MB per draft including the original message text), without passing file contents through the conversation.

The same four tools accept `from`, one of the senders `list_accounts` names. Any other address is refused, and nothing is sent or saved. Without `from`, a reply comes from the address the original was sent to if the account may use it, a reply to your own message keeps its sender, and everything else comes from the default sender. With `senderDomains`, this means that whoever writes to you determines which address of that domain a reply without `from` uses; pass `from` to choose it yourself.

All tools take an optional `account` argument; without it, the first configured account is used. Messages are addressed by their IMAP **UID** within a mailbox.

`get_message` and `get_attachment` also return `structuredContent` with a JSON output schema, so programs can read fields such as `downloadUrl`, `textInfo.nextOffset` or `kind` without parsing text.

On the HTTP server, the write tools are only listed if the server runs in read-write mode **and** the access token has the `mail:organize` scope; the delete tools additionally need `mail:delete`, `send_email` needs `mail:send`.

## Attachments

Every MCP client can show text, but support for images, embedded files and links differs between chat platforms, IDEs and automation tools. The server therefore does the work itself and offers several ways to get an attachment:

| `format` | Result | For |
| --- | --- | --- |
| `auto` (default) | Text for PDF, Word (`.docx`), Excel (`.xlsx`), attached e-mails (`.eml`), HTML, CSV and other text files. Images as image **plus** OCR text. Unknown types as base64 resource | Every chat client |
| `text` | Text only; fails if the type cannot be converted | Pipelines that only handle text |
| `raw` | Original file as base64 embedded resource (images as image) | Clients that handle embedded files |
| `images` | PDF pages rendered as PNG images (`pages`, max. `MCP_IMAP_RENDER_MAX_PAGES`) | Vision models, layouts, poor scans |
| `link` | Only metadata, `sha256`, `resource_link` and download link | Large files, programs, handing files to other tools |
| `base64` | The original file as base64 **plain text** (up to `MCP_IMAP_MAX_BASE64_BYTES`, default 1 MiB) | Fallback for tools that only take `content_base64` |

- **Detection by content:** PDFs and Office files are recognized by their content, also when the mail program sent them as `application/octet-stream`.
- **Long documents** come in chunks: `max_chars` (default `MCP_IMAP_MAX_BODY_CHARS`) and `offset`; the response contains `textInfo.nextOffset`. For PDFs, `pages: "2-4"` selects pages, and every page starts with `--- Page n of m ---`. Parsed documents are cached for 15 minutes, so paging does not parse the file again.
- **Scanned PDFs and images** have no text layer. Pages with almost no text are OCR'd with [tesseract.js](https://github.com/naptha/tesseract.js) (German and English bundled, at most `MCP_IMAP_OCR_MAX_PAGES` per call); `textInfo.ocrPages` lists them. OCR (`tesseract.js` with `@tesseract.js-data/deu` and `eng`), PDF rendering (`@napi-rs/canvas`) and pdf.js' standard fonts and CMaps (`pdfjs-dist`) are optional dependencies: if they are missing (e.g. `npm install --omit=optional`), text-layer PDFs still work and the response explains what is missing. The Docker image contains all of them.
- **Isolation:** files are parsed in a worker thread with a heap limit and a timeout, so a broken or malicious file cannot block or crash the server.
- **MCP resources:** every attachment has a URI `imap://{account}/{mailbox}/{uid}/{part}` that clients with resource support can read via `resources/read` (original file).
- **Download links (HTTP server):** `get_message` and `get_attachment` return a `downloadUrl` like `https://mail.example.com/attachments/<token>/Rechnung.pdf`. The signed token is the only credential, so code sandboxes, n8n, Zapier or `curl` can fetch the original file without the OAuth token. A link is valid for `MCP_IMAP_DOWNLOAD_TTL` seconds (10 minutes), works only for this one attachment of this user, stops working when the mailbox's UIDVALIDITY changes, and is served with `Content-Security-Policy: sandbox` and `nosniff`. Each download is written to the server log and, for writable mailboxes, to the `MCP Log` folder. Treat links like passwords while they are valid; disable them with `MCP_IMAP_DOWNLOAD_LINKS=false`.
- **Handing a file to another tool** (e.g. OpenBuchhaltung `upload_document`): first try the link. `format: "link"` returns `downloadUrl` and `sha256`, which go to the receiving tool's `source_url` and `client_sha256`, so the file travels server to server. Only if the tool has no URL parameter, rejects the link, or there is no link (stdio), use `format: "base64"` and pass the text as `content_base64`. That way the whole file passes through the model (a 200 KB PDF is well over 100,000 tokens), so it only suits small files. `get_skill` and the tool description tell the model this order.
- **Local files (stdio):** with `MCP_IMAP_DOWNLOAD_DIR=/path` the tool `save_attachment` saves all or selected attachments of a message into that directory (sanitized file names, existing files are never overwritten unless `overwrite: true`) and returns path, size and SHA-256 of each file.

## Mailbox notes and instance guide

**Notes** are rules and reminders on how the messages of one mailbox should be handled, e.g. "newsletters go to *95 Newsletter & Werbung*" or "invoices must be addressed to unikin GmbH". The model reads them with `get_notes` before working on a mailbox and stores new rules with `save_note` when the user states them. Notes are saved as messages in the `MCP Notes` folder **of that mailbox**:

- They apply to every client, every session and both server modes, and move with the mailbox.
- You can read them in any mail client.
- A note can apply to the whole mailbox or to one folder (`folder`).
- Only the notes tools can change the folder; `move_messages`, `update_flags` etc. reject it.
- Each change is written to the `MCP Log` folder.
- Saving and deleting needs write access to the mailbox (organize level); read-only clients can read notes.

**`get_skill`** returns a Markdown guide to the instance. It is built from the actual configuration (server mode, mailboxes with their access level, whether OCR, download links and notes are available) and lists workflows and rules. The content of `MCP_IMAP_SKILL_FILE` is appended as "Instructions for this instance". Use the file for house rules such as filing conventions or tone of replies. The file is read on every call, so changes apply without a restart. Clients that support MCP resources or prompts also get the guide as `mcp-imap://skill` and the prompt `mail_assistant`. The server instructions tell the model to call `get_skill` first.

## Signatures

Signatures are off by default. Set `MCP_IMAP_SIGNATURES_FOLDER`, for example to `Configuration/Signatures` (`/` separates nested folders on every server), to enable them. A mailbox can then hold signatures: messages in this folder, one per signature. The subject is the name, optionally followed by ` - ` and a rule for its use (`Office (english / formal) - For questions about invoices`); the plain text is the signature. Any mail client can write them.

If the mailbox has signatures, `save_draft`, `send_email`, `reply_message` and `forward_messages` need the argument `signature`: a name, or `none` if the user wants none. Without it nothing is sent or saved; the assistant gets the names and a rule for choosing by language, formality and use. The server puts the signature below the text, so it is always the stored wording. A mailbox without signatures behaves as before.

The tools of this server cannot change the signatures folder, so that no message can talk the assistant into planting a signature.

## Security notes

- Start in read-only mode unless you really need write access. In read-only mode, write tools do not exist for the model, and the IMAP session cannot modify mailboxes.
- Use app passwords and keep them out of config files by using `passwordEnv`.
- Tool results contain email content, which is untrusted input. A malicious email could try to instruct the model ("prompt injection"). Review actions such as sending or deleting before approving them in your client.
- Use `--no-send` if you want write access to mailboxes but never want the model to send email, and `--no-delete` if nothing may ever be deleted.
- Check the `MCP Log` folder to see what the model changed.
- Attachment text is untrusted input as well. Documents are parsed in an isolated worker with time and memory limits; download links are short-lived capability URLs.
- HTML nested deeper than 1000 levels is not converted to text (a notice is returned instead), because such messages could otherwise block the server.
- HTTP server: keep `MCP_IMAP_SECRET_KEY` secret and backed up, keep registration disabled unless you need it, and run it only behind HTTPS. The web UI uses `__Host-` cookies, CSRF tokens, a strict Content-Security-Policy and rate-limited login. Users can revoke connected applications at any time.

## Development

```bash
npm install
npm run build
npm test                 # unit + HTTP/OAuth tests; mailbox tests are skipped without a server
```

Integration tests run against [GreenMail](https://greenmail-mail-test.github.io/greenmail/):

```bash
docker run -d --rm -p 3025:3025 -p 3143:3143 \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.auth.disabled' \
  greenmail/standalone:2.1.14
IMAP_TEST_HOST=localhost npm test
```

You can also inspect the server interactively with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector node dist/index.js --read-only
```

## License

[MIT](LICENSE)
