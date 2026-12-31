import type { AccessLevel } from '../config.js';
import { LOCALES, type Translator } from './i18n.js';
import type { Grant, MailAccount, User } from './store.js';
import { SCOPES } from './oauth.js';

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const STYLE = `
:root { --bg:#f6f7f9; --card:#fff; --text:#1d2330; --muted:#5f6b7a; --border:#dde1e7; --accent:#2f5bea; --accent-text:#fff; --danger:#c62828; --ok:#2e7d32; }
@media (prefers-color-scheme: dark) { :root { --bg:#14171c; --card:#1d2128; --text:#e6e9ee; --muted:#9aa4b2; --border:#2f3540; --accent:#6d8dff; --accent-text:#0d1020; --danger:#ef6b6b; --ok:#6fcf73; } }
* { box-sizing: border-box; }
a { color:var(--accent); }
body { margin:0; font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; background:var(--bg); color:var(--text); }
header { display:flex; justify-content:space-between; align-items:center; padding:12px 16px; border-bottom:1px solid var(--border); background:var(--card); }
header .brand { font-weight:600; color:inherit; text-decoration:none; }
main { max-width:760px; margin:24px auto; padding:0 16px; }
.card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:20px; margin-bottom:20px; }
.narrow { max-width:420px; margin-left:auto; margin-right:auto; }
h1 { font-size:1.4rem; margin:0 0 12px; } h2 { font-size:1.1rem; margin:0 0 12px; }
label { display:block; margin:10px 0 4px; font-weight:500; }
input[type=text], input[type=password], input[type=number], input[type=email], select { width:100%; padding:8px 10px; border:1px solid var(--border); border-radius:6px; background:var(--bg); color:var(--text); font:inherit; }
.check { display:flex; gap:8px; align-items:flex-start; margin:8px 0; font-weight:normal; }
.check input { margin-top:4px; }
.grid { display:grid; grid-template-columns:1fr 120px; gap:0 12px; }
button, .button { display:inline-block; padding:8px 16px; border-radius:6px; border:1px solid var(--accent); background:var(--accent); color:var(--accent-text); font:inherit; cursor:pointer; text-decoration:none; }
button.secondary, .button.secondary { background:transparent; color:var(--text); border-color:var(--border); }
.row-actions { text-align:right; white-space:nowrap; }
button.danger { background:transparent; color:var(--danger); border-color:var(--danger); }
.actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:16px; }
.inline { display:inline; }
.muted { color:var(--muted); font-size:.9rem; }
.error { color:var(--danger); border:1px solid var(--danger); border-radius:6px; padding:8px 12px; margin-bottom:12px; }
.notice { color:var(--ok); border:1px solid var(--ok); border-radius:6px; padding:8px 12px; margin-bottom:12px; }
table { width:100%; border-collapse:collapse; } td, th { text-align:left; padding:8px 4px; border-bottom:1px solid var(--border); vertical-align:top; }
code { background:var(--bg); padding:1px 4px; border-radius:4px; word-break:break-all; }
fieldset { border:1px solid var(--border); border-radius:8px; margin:16px 0 0; padding:4px 14px 14px; } legend { padding:0 6px; color:var(--muted); }
@media (max-width:520px) { .grid { grid-template-columns:1fr; } }
`;

interface PageOptions {
  title: string;
  /** Translator for the UI language; also sets the `lang` attribute of the page. */
  t: Translator;
  user?: User;
  csrf: string;
  error?: string;
  notice?: string;
}

export function page(opts: PageOptions, body: string): string {
  const t = opts.t;
  const nav = opts.user
    ? `<div><span class="muted">${esc(opts.user.username)}</span>${
        opts.user.role === 'admin' ? ` <a class="button secondary" href="/admin">${esc(t('nav.admin'))}</a>` : ''
      } <form method="post" action="/logout" class="inline"><input type="hidden" name="csrf" value="${esc(opts.csrf)}">
       <button class="secondary" type="submit">${esc(t('nav.logout'))}</button></form></div>`
    : '';
  return `<!doctype html>
<html lang="${esc(t.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)} · mcp-imap</title><link rel="stylesheet" href="/static/style.css"></head>
<body><header><a class="brand" href="/account">mcp-imap</a>${nav}</header>
<main>${opts.error ? `<div class="error">${esc(opts.error)}</div>` : ''}${
    opts.notice ? `<div class="notice">${esc(opts.notice)}</div>` : ''
  }${body}</main></body></html>`;
}

function signInContext(t: Translator, host: string, clientName?: string): string {
  return `<p>${t('signin.server', { host: esc(host) })}</p>${
    clientName ? `<p>${t('signin.connect', { client: esc(clientName) })}</p>` : ''
  }<p class="muted">${esc(t('signin.hint'))}</p>`;
}

export function loginPage(
  opts: PageOptions & { next: string; username?: string; allowRegistration: boolean; host: string; clientName?: string },
): string {
  const t = opts.t;
  return page(
    opts,
    `<div class="card narrow"><h1>${esc(t('login.heading'))}</h1>${signInContext(t, opts.host, opts.clientName)}
<form method="post" action="/login">
<input type="hidden" name="csrf" value="${esc(opts.csrf)}"><input type="hidden" name="next" value="${esc(opts.next)}">
<label for="username">${esc(t('field.username'))}</label><input id="username" type="text" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus value="${esc(opts.username)}">
<label for="password">${esc(t('field.password'))}</label><input id="password" type="password" name="password" autocomplete="current-password" required>
<div class="actions"><button type="submit">${esc(t('login.submit'))}</button></div></form>
${
  opts.allowRegistration
    ? `<p class="muted">${t('login.noAccount', { href: `/signup?next=${encodeURIComponent(opts.next)}` })}</p>`
    : ''
}
</div>`,
  );
}

export function registerPage(opts: PageOptions & { next: string; username?: string; host: string; clientName?: string }): string {
  const t = opts.t;
  return page(
    opts,
    `<div class="card narrow"><h1>${esc(t('register.heading'))}</h1>${signInContext(t, opts.host, opts.clientName)}
<form method="post" action="/signup">
<input type="hidden" name="csrf" value="${esc(opts.csrf)}"><input type="hidden" name="next" value="${esc(opts.next)}">
<label for="username">${esc(t('field.username'))}</label><input id="username" type="text" name="username" autocomplete="username" required value="${esc(opts.username)}">
<label for="password">${esc(t('register.password'))}</label><input id="password" type="password" name="password" autocomplete="new-password" minlength="10" required>
<label for="password2">${esc(t('register.repeat'))}</label><input id="password2" type="password" name="password2" autocomplete="new-password" minlength="10" required>
<div class="actions"><button type="submit">${esc(t('register.submit'))}</button></div></form>
<p class="muted">${t('register.already', { href: `/login?next=${encodeURIComponent(opts.next)}` })}</p></div>`,
  );
}

/** First-run page: shown while the database has no user. */
export function setupPage(opts: PageOptions & { next: string; username?: string; host: string }): string {
  const t = opts.t;
  return page(
    opts,
    `<div class="card narrow"><h1>${esc(t('setup.heading'))}</h1>
<p>${t('signin.server', { host: esc(opts.host) })}</p>
<p class="muted">${esc(t('setup.intro'))}</p>
<form method="post" action="/setup">
<input type="hidden" name="csrf" value="${esc(opts.csrf)}"><input type="hidden" name="next" value="${esc(opts.next)}">
<label for="code">${esc(t('setup.code'))}</label><input id="code" type="text" name="code" autocomplete="off" autocapitalize="none" spellcheck="false" required autofocus>
<span class="muted">${esc(t('setup.codeHint'))}</span>
<label for="username">${esc(t('field.username'))}</label><input id="username" type="text" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required value="${esc(opts.username)}">
<label for="password">${esc(t('register.password'))}</label><input id="password" type="password" name="password" autocomplete="new-password" minlength="10" required>
<label for="password2">${esc(t('register.repeat'))}</label><input id="password2" type="password" name="password2" autocomplete="new-password" minlength="10" required>
<div class="actions"><button type="submit">${esc(t('setup.submit'))}</button></div></form></div>`,
  );
}

export interface AdminUserRow extends User {
  accounts: number;
}

export function adminPage(
  opts: PageOptions & { users: AdminUserRow[]; allowRegistration: boolean; registrationLocked: boolean },
): string {
  const t = opts.t;
  const csrf = `<input type="hidden" name="csrf" value="${esc(opts.csrf)}">`;
  const currentUserId = opts.user?.id;
  const date = (ts: number) => esc(new Date(ts * 1000).toISOString().slice(0, 10));

  const rows = opts.users
    .map((u) => {
      const self = u.id === currentUserId;
      const isAdmin = u.role === 'admin';
      // A deactivated user cannot become an administrator.
      const roleForm = !u.active && !isAdmin ? '' : `<form method="post" action="/admin/users/${u.id}/role" class="inline">${csrf}<input type="hidden" name="role" value="${isAdmin ? 'user' : 'admin'}"><button class="secondary" type="submit">${esc(t(isAdmin ? 'admin.makeUser' : 'admin.makeAdmin'))}</button></form>`;
      const deleteForm = self
        ? ''
        : `<form method="post" action="/admin/users/${u.id}/delete" class="inline">${csrf}<button class="danger" type="submit">${esc(t('btn.delete'))}</button></form>`;
      return `<tr><td><strong>${esc(u.username)}</strong>${self ? ` ${esc(t('admin.you'))}` : ''}<br><span class="muted">${esc(t(`role.${u.role}`))}${u.active ? '' : ` · ${esc(t('admin.inactive'))}`}</span></td>
<td>${u.accounts}</td><td><span class="muted">${date(u.created_at)}</span></td>
<td class="row-actions">${roleForm} ${deleteForm}</td></tr>`;
    })
    .join('');

  const others = opts.users.filter((u) => u.id !== currentUserId);
  const open = opts.allowRegistration;
  const registrationForm = opts.registrationLocked
    ? `<p class="muted">${t('admin.regLocked')}</p>`
    : `<p class="muted">${esc(t('admin.regHint'))}</p>
<form method="post" action="/admin/registration">${csrf}
<div class="actions"><button${open ? ' class="danger"' : ''} type="submit" name="enabled" value="${open ? '0' : '1'}">${esc(t(open ? 'admin.regClose' : 'admin.regOpen'))}</button></div></form>`;

  return page(
    opts,
    `<div class="card"><h1>${esc(t('admin.title'))}</h1>
<h2>${esc(t('admin.registration'))}</h2>
<p>${t('admin.regState', { state: esc(t(open ? 'admin.open' : 'admin.closed')) })}</p>
${registrationForm}</div>
<div class="card"><h2>${esc(t('admin.users'))}</h2>
<table><tr><th>${esc(t('admin.colUser'))}</th><th>${esc(t('account.mailAccounts'))}</th><th>${esc(t('admin.colCreated'))}</th><th></th></tr>${rows}</table>
<p class="muted">${esc(t('admin.roleHint'))}</p></div>
<div class="card"><h2>${esc(t('admin.addUser'))}</h2>
<form method="post" action="/admin/users">${csrf}
<label for="new-username">${esc(t('field.username'))}</label><input id="new-username" type="text" name="username" autocomplete="off" autocapitalize="none" spellcheck="false" required>
<label for="new-password">${esc(t('register.password'))}</label><input id="new-password" type="password" name="password" autocomplete="new-password" minlength="10" required>
<div class="actions"><button type="submit">${esc(t('admin.addUser'))}</button></div></form></div>
${
  others.length
    ? `<div class="card"><h2>${esc(t('admin.resetPassword'))}</h2>
<form method="post" action="/admin/password">${csrf}
<label for="reset-user">${esc(t('admin.user'))}</label><select id="reset-user" name="user_id" required>${others
        .map((u) => `<option value="${u.id}">${esc(u.username)}</option>`)
        .join('')}</select>
<label for="reset-password">${esc(t('password.new'))}</label><input id="reset-password" type="password" name="password" autocomplete="new-password" minlength="10" required>
<label class="check"><input type="checkbox" name="revoke" value="1"> ${esc(t('admin.revokeApps'))}</label>
<p class="muted">${esc(t('admin.resetHint'))}</p>
<div class="actions"><button type="submit">${esc(t('admin.setPassword'))}</button></div></form></div>`
    : ''
}`,
  );
}

export function consentPage(
  opts: PageOptions & {
    requestId: string;
    clientName: string;
    redirectHost: string;
    requested: string[];
    /** Permissions of the newest connection of this user with the same application; preselected as well. */
    previous?: string[];
    available: string[];
    accountCount: number;
    managed: boolean;
  },
): string {
  const t = opts.t;
  const checks = opts.available
    .map((scope) => {
      const required = scope === SCOPES.read;
      const checked = required || opts.requested.includes(scope) || Boolean(opts.previous?.includes(scope));
      return `<label class="check"><input type="checkbox" name="scope" value="${esc(scope)}"${checked ? ' checked' : ''}${
        required ? ' disabled' : ''
      }><span><strong>${esc(t(`scope.${scope}`))}</strong><br><span class="muted">${esc(scope)}</span></span></label>`;
    })
    .join('');
  return page(
    opts,
    `<div class="card narrow"><h1>${esc(t('consent.heading'))}</h1>
<p>${t('consent.intro', { client: esc(opts.clientName) })}</p>
<p class="muted">${t('consent.redirect', { host: esc(opts.redirectHost) })}</p>
${
  opts.accountCount === 0
    ? `<div class="error">${opts.managed ? esc(t('account.managed')) : t('consent.noAccount')}</div>`
    : ''
}
<form method="post" action="/oauth/consent">
<input type="hidden" name="csrf" value="${esc(opts.csrf)}"><input type="hidden" name="request" value="${esc(opts.requestId)}">
<input type="hidden" name="scope" value="${SCOPES.read}">
<fieldset><legend>${esc(t('consent.permissions'))}</legend>${checks}</fieldset>
${opts.previous ? `<p class="muted">${esc(t('consent.previous'))}</p>` : ''}
<p class="muted">${esc(t('consent.note'))}</p>
<div class="actions"><button type="submit" name="action" value="approve">${esc(t('consent.allow'))}</button>
<button class="secondary" type="submit" name="action" value="deny">${esc(t('consent.deny'))}</button></div></form></div>`,
  );
}

export const ACCESS_LABELS: Record<AccessLevel, { titleKey: string; textKey: string }> = {
  read: { titleKey: 'access.read.title', textKey: 'access.read.text' },
  organize: { titleKey: 'access.organize.title', textKey: 'access.organize.text' },
  'organize-send': { titleKey: 'access.organize-send.title', textKey: 'access.organize-send.text' },
  full: { titleKey: 'access.full.title', textKey: 'access.full.text' },
};

export function accessLabel(t: Translator, level: AccessLevel): { title: string; text: string } {
  return { title: t(ACCESS_LABELS[level].titleKey), text: t(ACCESS_LABELS[level].textKey) };
}

const ACCESS_ORDER: AccessLevel[] = ['read', 'organize', 'organize-send', 'full'];

function accessFieldset(t: Translator, current: AccessLevel): string {
  return `<fieldset><legend>${esc(t('form.mailboxPerms'))}</legend>
<p class="muted">${esc(t('form.mailboxPermsHint'))}</p>
${ACCESS_ORDER.map(
  (level) => `<label class="check"><input type="radio" name="access" value="${level}"${level === current ? ' checked' : ''}>
<span><strong>${esc(accessLabel(t, level).title)}</strong><br><span class="muted">${esc(accessLabel(t, level).text)}</span></span></label>`,
).join('\n')}
</fieldset>`;
}

function accountForm(t: Translator, csrf: string, account?: MailAccount): string {
  const s = account?.settings;
  const action = account ? `/account/mail/${account.id}` : '/account/mail';
  const v = (value: unknown) => esc(value ?? '');
  const checked = (value: boolean | undefined, fallback: boolean) => ((value ?? fallback) ? ' checked' : '');
  return `<form method="post" action="${action}">
<input type="hidden" name="csrf" value="${esc(csrf)}">
<label>${esc(t('form.accountName'))}</label><input type="text" name="name" required pattern="[A-Za-z0-9._-]{1,50}" value="${v(account?.name ?? (account ? '' : 'default'))}">
<span class="muted">${t('form.accountNameHint')}</span>
<fieldset><legend>IMAP</legend>
<div class="grid"><div><label>${esc(t('form.host'))}</label><input type="text" name="imap_host" required value="${v(s?.imap.host)}"></div>
<div><label>${esc(t('form.port'))}</label><input type="number" name="imap_port" min="1" max="65535" value="${v(s?.imap.port ?? 993)}"></div></div>
<label class="check"><input type="checkbox" name="imap_secure" value="1"${checked(s?.imap.secure, true)}> ${esc(t('form.imapTls'))}</label>
<label>${esc(t('field.username'))}</label><input type="text" name="imap_user" required autocomplete="off" value="${v(s?.imap.user)}">
<label>${esc(t('field.password'))}${account ? t('form.passwordKeep') : ''}</label><input type="password" name="imap_password" autocomplete="new-password"${account ? '' : ' required'}>
<label class="check"><input type="checkbox" name="imap_tls_insecure" value="1"${checked(s ? !s.imap.tlsRejectUnauthorized : false, false)}> ${esc(t('form.selfSigned'))}</label>
</fieldset>
<fieldset><legend>${esc(t('form.smtpLegend'))}</legend>
<div class="grid"><div><label>${esc(t('form.host'))}</label><input type="text" name="smtp_host" value="${v(s?.smtp?.host)}"></div>
<div><label>${esc(t('form.port'))}</label><input type="number" name="smtp_port" min="1" max="65535" value="${v(s?.smtp?.port ?? 465)}"></div></div>
<label class="check"><input type="checkbox" name="smtp_secure" value="1"${checked(s?.smtp?.secure, true)}> ${esc(t('form.smtpTls'))}</label>
<label>${esc(t('field.username'))}${t('form.smtpUserHint')}</label><input type="text" name="smtp_user" autocomplete="off" value="${v(
    s?.smtp && s.smtp.user !== s.imap.user ? s.smtp.user : '',
  )}">
<label>${esc(t('field.password'))}${account ? t('form.smtpPasswordHintEdit') : t('form.smtpPasswordHintNew')}</label><input type="password" name="smtp_password" autocomplete="new-password">
<label>${esc(t('form.from'))}</label><input type="text" name="smtp_from" placeholder="Jane Doe &lt;jane@example.com&gt;" value="${v(s?.smtp?.from)}">
<label class="check"><input type="checkbox" name="smtp_save_to_sent" value="1"${checked(s?.smtp?.saveToSent, true)}> ${esc(t('form.saveToSent'))}</label>
</fieldset>
${accessFieldset(t, s?.access ?? 'organize')}
<div class="actions"><button type="submit">${esc(account ? t('btn.save') : t('form.addBtn'))}</button>${
    account ? `<a class="button secondary" href="/account">${esc(t('btn.cancel'))}</a>` : ''
  }</div></form>`;
}

export function accountPage(
  opts: PageOptions & { accounts: MailAccount[]; grants: (Grant & { client_name?: string })[]; mcpUrl: string; mode: string },
): string {
  const t = opts.t;
  const csrf = esc(opts.csrf);
  const accounts = opts.accounts.length
    ? `<table><tr><th>${esc(t('account.colName'))}</th><th>${esc(t('account.colLogin'))}</th><th></th></tr>${opts.accounts
        .map(
          (a) => `<tr><td><strong>${esc(a.name)}</strong><br><span class="muted">${esc(accessLabel(t, a.settings.access).title)}</span></td>
<td>${esc(a.settings.imap.user)}<br><span class="muted">${esc(a.settings.imap.host)}${a.settings.smtp ? ' · SMTP ' + esc(a.settings.smtp.host) : ''}</span></td>
<td class="row-actions">
<form method="post" action="/account/mail/${a.id}/test" class="inline"><input type="hidden" name="csrf" value="${csrf}"><button class="secondary" type="submit">${esc(t('btn.test'))}</button></form>
<a class="button secondary" href="/account/mail/${a.id}">${esc(t('btn.edit'))}</a>
<form method="post" action="/account/mail/${a.id}/delete" class="inline"><input type="hidden" name="csrf" value="${csrf}"><button class="danger" type="submit">${esc(t('btn.delete'))}</button></form>
</td></tr>`,
        )
        .join('')}</table>`
    : `<p class="muted">${esc(t('account.noAccounts'))}</p>`;

  const grants = opts.grants.length
    ? `<table><tr><th>${esc(t('account.colApp'))}</th><th>${esc(t('account.colPerms'))}</th><th></th></tr>${opts.grants
        .map(
          (g) => `<tr><td>${esc(g.client_name || g.client_id)}<br><span class="muted">${t('account.since', {
            date: esc(new Date(g.created_at * 1000).toISOString().slice(0, 10)),
          })}${
            g.last_used_at
              ? t('account.lastRefresh', { date: esc(new Date(g.last_used_at * 1000).toISOString().slice(0, 10)) })
              : ''
          }</span></td>
<td>${g.scopes.map((s) => `<code>${esc(s)}</code>`).join(' ')}</td>
<td class="row-actions"><form method="post" action="/account/grants/${g.id}/revoke" class="inline"><input type="hidden" name="csrf" value="${csrf}"><button class="danger" type="submit">${esc(t('btn.revoke'))}</button></form></td></tr>`,
        )
        .join('')}</table>`
    : `<p class="muted">${esc(t('account.noApps'))}</p>`;

  return page(
    opts,
    `<div class="card"><h1>${esc(t('account.heading'))}</h1>
<p>${esc(t('account.addUrl'))}</p>
<p><code>${esc(opts.mcpUrl)}</code></p>
<p class="muted">${t('account.mode', { mode: esc(t(`mode.${opts.mode}`)) })}</p>
<p class="muted">${t('account.permsExplain')}</p></div>
<div class="card"><h2>${esc(t('account.mailAccounts'))}</h2>${accounts}</div>
<div class="card"><h2>${esc(t('account.addMailAccount'))}</h2>${accountForm(t, opts.csrf)}</div>
<div class="card"><h2>${esc(t('account.connectedApps'))}</h2>${grants}</div>
<div class="card"><h2>${esc(t('account.changePassword'))}</h2>
<form method="post" action="/account/password"><input type="hidden" name="csrf" value="${csrf}">
<label>${esc(t('password.current'))}</label><input type="password" name="current" autocomplete="current-password" required>
<label>${esc(t('password.new'))}</label><input type="password" name="password" autocomplete="new-password" minlength="10" required>
<div class="actions"><button type="submit">${esc(t('password.change'))}</button></div></form></div>
<div class="card"><h2>${esc(t('account.language'))}</h2>
<form method="post" action="/account/lang"><input type="hidden" name="csrf" value="${csrf}">
${['', 'en', 'fr']
  .map(
    (lang) =>
      `<label class="check"><input type="radio" name="lang" value="${lang}"${(opts.user?.lang ?? '') === lang ? ' checked' : ''}> ${
        lang === '' ? esc(t('lang.auto')) : esc(lang === 'en' ? 'English' : 'Français')
      }</label>`,
  )
  .join('\n')}
<p class="muted">${esc(t('lang.autoHint', { locales: LOCALES.map((l) => t(`lang.name.${l}`)).join(' / ') }))}</p>
<div class="actions"><button type="submit">${esc(t('btn.save'))}</button></div></form></div>`,
  );
}

export function editAccountPage(opts: PageOptions & { account: MailAccount }): string {
  return page(
    opts,
    `<div class="card"><h1>${esc(opts.t('edit.title', { name: opts.account.name }))}</h1>${accountForm(opts.t, opts.csrf, opts.account)}</div>`,
  );
}

export function messagePage(opts: PageOptions & { heading: string; text: string }): string {
  return page(opts, `<div class="card narrow"><h1>${esc(opts.heading)}</h1><p>${esc(opts.text)}</p></div>`);
}
