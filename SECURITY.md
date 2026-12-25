# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue or pull request:

**[Report a vulnerability](https://github.com/unikinCK/mcp-imap/security/advisories/new)** (GitHub account required; you can also find it under *Security* → *Report a vulnerability*)

Helpful details:

- the affected version or commit, and whether you use stdio or the HTTP server
- what an attacker can achieve and what they need for it (a crafted email, a user account, access to the network, ...)
- steps to reproduce it, for example a minimal test message
- a suggested fix, if you have one

Please use a test mailbox and do not include real emails, passwords, tokens or your `MCP_IMAP_SECRET_KEY`.

We discuss the report with you in the private advisory and publish the details once a fix is available. If you like, we credit you there.

## Supported versions

Fixes are made on `main` and are part of the next release. Older releases do not receive separate updates.

## Scope

Examples of what we want to know about:

- messages or attachments that crash or block the server, or run code
- access to the mailboxes, notes or attachments of another user
- ways around the permission levels (read-only, organizing, sending, deleting) or the OAuth scopes
- leaks of stored mail passwords, tokens or download links

Known advisories in dependencies can be reported as a normal issue, unless you found a way to exploit them in mcp-imap.

Text in emails can try to give instructions to the model (prompt injection). No server can rule this out completely; see the [security notes](README.md#security-notes) for how to limit the effects. Ways to get around these protections are in scope.
