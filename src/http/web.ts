import express, { type Request, type Response, type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { ACCESS_LEVELS, type AccessLevel } from '../config.js';
import type { HttpConfig } from './config.js';
import { resolveLocale, translateError, translator, type Translator } from './i18n.js';
import { randomToken, safeEqual } from './crypto.js';
import { grantableScopes, normalizeScopes } from './oauth.js';
import type { SetupCode } from './setup.js';
import { type MailAccountSettings, sameMailbox, type Store, type User } from './store.js';
import {
  accountPage,
  adminPage,
  consentPage,
  editAccountPage,
  loginPage,
  messagePage,
  registerPage,
  setupPage,
  STYLE,
} from './views.js';

interface WebOptions {
  store: Store;
  config: HttpConfig;
  setupCode: SetupCode;
  /** Called whenever the mail accounts or grants of a user change. */
  onUserChanged: (userId: number) => void;
}

const SESSION_TTL = 7 * 24 * 3600;

function parseCookies(req: Request): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    try {
      result[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      // ignore malformed cookies
    }
  }
  return result;
}

/** Only allow local redirects after login, never to other hosts. */
function safeNext(value: unknown): string {
  const next = typeof value === 'string' ? value : '';
  return next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/account';
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  return typeof value === 'string' ? [value] : [];
}

function parsePort(value: unknown, fallback: number): number {
  const n = Number.parseInt(str(value), 10);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
}

/** Builds account settings from the form. Empty password fields keep the previous values. */
function settingsFromForm(body: Record<string, unknown>, previous?: MailAccountSettings): { name: string; settings: MailAccountSettings } {
  const name = str(body.name);
  if (!/^[A-Za-z0-9._-]{1,50}$/.test(name)) throw new Error('Invalid account name.');
  const imapSecure = body.imap_secure === '1';
  const imapPassword = typeof body.imap_password === 'string' && body.imap_password ? body.imap_password : previous?.imap.password;
  const imap = {
    host: str(body.imap_host),
    port: parsePort(body.imap_port, imapSecure ? 993 : 143),
    secure: imapSecure,
    user: str(body.imap_user),
    password: imapPassword ?? '',
    tlsRejectUnauthorized: body.imap_tls_insecure !== '1',
  };
  if (!imap.host || !imap.user || !imap.password) throw new Error('IMAP host, username and password are required.');

  let smtp: MailAccountSettings['smtp'];
  const smtpHost = str(body.smtp_host);
  if (smtpHost) {
    const smtpSecure = body.smtp_secure === '1';
    const smtpUser = str(body.smtp_user) || imap.user;
    const newPassword = typeof body.smtp_password === 'string' ? body.smtp_password : '';
    // Keep a previously stored separate SMTP password, otherwise fall back to the IMAP password.
    const prevSmtpPassword = previous?.smtp && previous.smtp.password !== previous.imap.password ? previous.smtp.password : undefined;
    const server = { host: smtpHost, port: parsePort(body.smtp_port, smtpSecure ? 465 : 587), secure: smtpSecure };
    const kept = previous && sameMailbox(previous, { imap, smtp: server }) ? previous.smtp : undefined;
    smtp = {
      ...server,
      user: smtpUser,
      password: newPassword || prevSmtpPassword || imap.password,
      from: str(body.smtp_from) || smtpUser,
      // Not on the form, but they belong to the mailbox.
      ...(kept && { senders: kept.senders, senderDomains: kept.senderDomains }),
      tlsRejectUnauthorized: imap.tlsRejectUnauthorized,
      saveToSent: body.smtp_save_to_sent === '1',
    };
  }
  const access = (ACCESS_LEVELS as string[]).includes(String(body.access)) ? (body.access as AccessLevel) : 'organize';
  return { name, settings: { imap, smtp, access } };
}

async function testAccount(settings: MailAccountSettings, t: Translator): Promise<string> {
  const { imap } = settings;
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
  await client.connect();
  const boxes = await client.list();
  await client.logout();
  let result = t('test.imapOk', { count: boxes.length });
  if (settings.smtp) {
    const smtp = settings.smtp;
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: smtp.user ? { user: smtp.user, pass: smtp.password ?? '' } : undefined,
      tls: { rejectUnauthorized: smtp.tlsRejectUnauthorized },
      connectionTimeout: 15_000,
    });
    try {
      await transport.verify();
      result += ' ' + t('test.smtpOk');
    } finally {
      transport.close();
    }
  }
  return result;
}

export function webRouter({ store, config, setupCode, onUserChanged }: WebOptions): Router {
  const router = express.Router();
  const secure = config.publicUrl.protocol === 'https:';
  // __Host- cookies are bound to this exact origin; they require the Secure attribute.
  const SESSION_COOKIE = secure ? '__Host-mcpimap_session' : 'mcpimap_session';
  const CSRF_COOKIE = secure ? '__Host-mcpimap_csrf' : 'mcpimap_csrf';
  const mcpUrl = new URL('/mcp', config.publicUrl).href;

  router.use(express.urlencoded({ extended: false, limit: '100kb' }));
  router.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    next();
  });

  const setCookie = (res: Response, name: string, value: string, maxAge: number) => {
    res.cookie(name, value, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: maxAge * 1000 });
  };

  /** Double-submit CSRF token: the cookie value must be echoed in each form. */
  const csrfToken = (req: Request, res: Response): string => {
    let token = parseCookies(req)[CSRF_COOKIE];
    if (!token || token.length < 20) {
      token = randomToken(24);
      setCookie(res, CSRF_COOKIE, token, SESSION_TTL);
    }
    return token;
  };
  const checkCsrf = (req: Request): boolean => {
    const cookie = parseCookies(req)[CSRF_COOKIE];
    const sent = typeof req.body?.csrf === 'string' ? req.body.csrf : '';
    return Boolean(cookie && sent && safeEqual(cookie, sent));
  };
  const currentUser = (req: Request): User | undefined => {
    const sid = parseCookies(req)[SESSION_COOKIE];
    return sid ? store.sessionUser(sid) : undefined;
  };

  const render = (res: Response, html: string, status = 200) => res.status(status).type('html').send(html);

  /** UI language of a request: the user's choice from the account page, then `MCP_IMAP_LANG`, then `Accept-Language`. */
  const tOf = (req: Request, user = currentUser(req)): Translator =>
    translator(resolveLocale(config.lang, req.headers['accept-language'], user?.lang));

  /** Where the user signs in: server host and, during an OAuth flow, the requesting application. */
  const signInContext = (next: string) => {
    let clientName: string | undefined;
    const url = new URL(next, config.publicUrl);
    const requestId = url.pathname === '/oauth/consent' ? url.searchParams.get('request') : null;
    const request = requestId ? store.getAuthRequest(requestId) : undefined;
    if (request) clientName = store.getClient(request.clientId)?.client_name || request.clientId;
    return { host: config.publicUrl.host, clientName };
  };

  const forbidden = (req: Request, res: Response) => {
    const t = tOf(req);
    return render(
      res,
      messagePage({
        title: t('msg.error'),
        t,
        csrf: csrfToken(req, res),
        heading: t('msg.rejected'),
        text: t('msg.invalidCsrf'),
      }),
      403,
    );
  };

  /** Route wrapper that requires a logged-in user (and a valid CSRF token for POST). */
  const authed =
    (fn: (req: Request, res: Response, user: User) => unknown) => async (req: Request, res: Response) => {
      const user = currentUser(req);
      if (!user) return res.redirect(303, `/login?next=${encodeURIComponent(req.method === 'GET' ? req.originalUrl : '/account')}`);
      if (req.method === 'POST' && !checkCsrf(req)) return forbidden(req, res);
      try {
        await fn(req, res, user);
      } catch (err) {
        const t = tOf(req);
        render(
          res,
          messagePage({
            title: t('msg.error'),
            t,
            user,
            csrf: csrfToken(req, res),
            heading: t('msg.wentWrong'),
            text: translateError((err as Error).message, t),
          }),
          400,
        );
      }
    };

  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });

  router.get('/static/style.css', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=3600').type('css').send(STYLE);
  });

  router.get('/', (_req, res) => res.redirect(302, setupCode.required() ? '/setup' : '/account'));

  /** Whether visitors may create their own account. MCP_IMAP_ALLOW_REGISTRATION=false overrides the admin area. */
  const registrationLocked = config.allowRegistration === false;
  const allowRegistration = () => {
    if (registrationLocked) return false;
    const stored = store.getSetting('allow_registration');
    return stored === undefined ? config.allowRegistration === true : stored === '1';
  };

  // ---- first-run setup ------------------------------------------------------------------------

  const showSetup = (req: Request, res: Response, next: string, extra: { username?: string; error?: string } = {}, status = 200) => {
    const t = tOf(req);
    return render(res, setupPage({ title: t('setup.title'), t, csrf: csrfToken(req, res), next, host: config.publicUrl.host, ...extra }), status);
  };

  router.get('/setup', (req, res) => {
    if (!setupCode.required()) return res.redirect(303, '/login');
    showSetup(req, res, safeNext(req.query.next));
  });

  router.post('/setup', loginLimiter, async (req, res) => {
    if (!setupCode.required()) return res.redirect(303, '/login');
    if (!checkCsrf(req)) return forbidden(req, res);
    const next = safeNext(req.body?.next);
    const t = tOf(req);
    const username = str(req.body?.username);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!setupCode.matches(str(req.body?.code))) {
      return showSetup(req, res, next, { username, error: t('setup.wrongCode') }, 403);
    }
    try {
      if (password !== req.body?.password2) throw new Error('Passwords do not match.');
      // createUser makes the first user ever created the administrator, atomically.
      const user = await store.createUser(username, password);
      if (user.role !== 'admin') {
        // A concurrent request created the administrator first.
        store.deleteUser(user.id);
        return res.redirect(303, '/login');
      }
      setCookie(res, SESSION_COOKIE, store.createSession(user.id, SESSION_TTL), SESSION_TTL);
      res.redirect(303, next === '/account' ? `/account?notice=${encodeURIComponent(t('setup.done'))}` : next);
    } catch (err) {
      showSetup(req, res, next, { username, error: translateError((err as Error).message, t) }, 400);
    }
  });

  // ---- login / logout / registration ----------------------------------------------------------

  router.get('/login', (req, res) => {
    const next = safeNext(req.query.next);
    if (setupCode.required()) return res.redirect(303, `/setup?next=${encodeURIComponent(next)}`);
    if (currentUser(req)) return res.redirect(303, next);
    const t = tOf(req);
    render(res, loginPage({ title: t('login.title'), t, csrf: csrfToken(req, res), next, allowRegistration: allowRegistration(), ...signInContext(next) }));
  });

  router.post('/login', loginLimiter, async (req, res) => {
    const next = safeNext(req.body?.next);
    if (!checkCsrf(req)) return forbidden(req, res);
    const t = tOf(req);
    const username = str(req.body?.username);
    const user = await store.authenticate(username, typeof req.body?.password === 'string' ? req.body.password : '');
    if (!user) {
      return render(
        res,
        loginPage({ title: t('login.title'), t, csrf: csrfToken(req, res), next, username, allowRegistration: allowRegistration(), error: t('login.invalid'), ...signInContext(next) }),
        401,
      );
    }
    const old = parseCookies(req)[SESSION_COOKIE];
    if (old) store.deleteSession(old);
    setCookie(res, SESSION_COOKIE, store.createSession(user.id, SESSION_TTL), SESSION_TTL);
    res.redirect(303, next);
  });

  router.post('/logout', (req, res) => {
    if (!checkCsrf(req)) return forbidden(req, res);
    const sid = parseCookies(req)[SESSION_COOKIE];
    if (sid) store.deleteSession(sid);
    res.clearCookie(SESSION_COOKIE, { path: '/', secure, httpOnly: true, sameSite: 'lax' });
    res.redirect(303, '/login');
  });

  // The OAuth authorization server already serves POST /register (dynamic client
  // registration) and Express answers GET /register with 405, so the web
  // self-registration page lives at /signup.
  router.get('/signup', (req, res) => {
    if (setupCode.required()) return res.redirect(303, '/setup');
    if (!allowRegistration()) return res.redirect(303, '/login');
    const next = safeNext(req.query.next);
    const t = tOf(req);
    render(res, registerPage({ title: t('register.title'), t, csrf: csrfToken(req, res), next, ...signInContext(next) }));
  });

  router.post('/signup', loginLimiter, async (req, res) => {
    // The first account becomes the administrator, so it can only be created with the setup code.
    if (setupCode.required()) return res.redirect(303, '/setup');
    if (!allowRegistration()) return res.redirect(303, '/login');
    if (!checkCsrf(req)) return forbidden(req, res);
    const next = safeNext(req.body?.next);
    const t = tOf(req);
    const username = str(req.body?.username);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    try {
      if (password !== req.body?.password2) throw new Error('Passwords do not match.');
      const user = await store.createUser(username, password);
      setCookie(res, SESSION_COOKIE, store.createSession(user.id, SESSION_TTL), SESSION_TTL);
      res.redirect(303, next);
    } catch (err) {
      render(res, registerPage({ title: t('register.title'), t, csrf: csrfToken(req, res), next, username, error: translateError((err as Error).message, t), ...signInContext(next) }), 400);
    }
  });

  // ---- OAuth consent --------------------------------------------------------------------------

  router.get('/oauth/consent', (req, res) => {
    const requestId = str(req.query.request);
    const request = store.getAuthRequest(requestId);
    const t = tOf(req);
    if (!request) {
      return render(
        res,
        messagePage({ title: t('consent.expiredTitle'), t, csrf: csrfToken(req, res), heading: t('consent.expiredTitle'), text: t('consent.expiredText') }),
        400,
      );
    }
    const user = currentUser(req);
    if (!user) return res.redirect(303, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    const client = store.getClient(request.clientId);
    // An application that connects again is offered what the user gave it last time, not just what it asks for.
    const previous = store.lastScopes(user.id, request.clientId);
    render(
      res,
      consentPage({
        title: t('consent.title'),
        t,
        user,
        csrf: csrfToken(req, res),
        requestId,
        clientName: client?.client_name || request.clientId,
        redirectHost: new URL(request.redirectUri).host || request.redirectUri,
        requested: normalizeScopes(request.scopes),
        previous: previous && normalizeScopes(previous),
        available: grantableScopes(config),
        accountCount: store.listMailAccounts(user.id).length,
        managed: managed(user),
      }),
    );
  });

  router.post(
    '/oauth/consent',
    authed((req, res, user) => {
      const requestId = str(req.body?.request);
      const request = store.getAuthRequest(requestId);
      if (!request) throw new Error('Authorization request expired. Please start again from your MCP client.');
      store.deleteAuthRequest(requestId);

      const target = new URL(request.redirectUri);
      if (request.state !== undefined) target.searchParams.set('state', request.state);
      if (req.body?.action !== 'approve') {
        target.searchParams.set('error', 'access_denied');
        target.searchParams.set('error_description', 'The user denied the request');
        return res.redirect(303, target.href);
      }
      const available = grantableScopes(config);
      // Delete and send imply organize; anything not offered by the server is dropped.
      const scopes = normalizeScopes(list(req.body?.scope)).filter((s) => available.includes(s));
      const code = store.createAuthCode({ ...request, scopes, userId: user.id });
      target.searchParams.set('code', code);
      res.redirect(303, target.href);
    }),
  );

  // ---- account management ---------------------------------------------------------------------

  /** With MCP_IMAP_ACCOUNT_SELF_SERVICE=false only administrators reach the pages below /account. */
  const managed = (user: User) => !config.accountSelfService && user.role !== 'admin';

  router.use('/account', (req, res, next) => {
    const user = currentUser(req);
    if (!user || !managed(user)) return next();
    const t = tOf(req);
    render(
      res,
      messagePage({ title: t('account.title'), t, user, csrf: csrfToken(req, res), heading: t('account.title'), text: t('account.managed') }),
      403,
    );
  });

  const showAccount = (req: Request, res: Response, user: User, extra: { error?: string; notice?: string } = {}, status = 200) => {
    const t = tOf(req);
    return render(
      res,
      accountPage({
        title: t('account.title'),
        t,
        user,
        csrf: csrfToken(req, res),
        accounts: store.listMailAccounts(user.id),
        grants: store.listGrants(user.id),
        mcpUrl,
        mode: config.mode,
        ...extra,
      }),
      status,
    );
  };

  router.get(
    '/account',
    authed((req, res, user) => {
      const notice = typeof req.query.notice === 'string' ? req.query.notice.slice(0, 300) : undefined;
      showAccount(req, res, user, { notice });
    }),
  );

  router.post(
    '/account/mail',
    authed((req, res, user) => {
      const t = tOf(req);
      try {
        const { name, settings } = settingsFromForm(req.body ?? {});
        store.saveMailAccount(user.id, undefined, name, settings);
        onUserChanged(user.id);
        res.redirect(303, `/account?notice=${encodeURIComponent(t('notice.accountAdded', { name }))}`);
      } catch (err) {
        showAccount(req, res, user, { error: translateError((err as Error).message, t) }, 400);
      }
    }),
  );

  router.get(
    '/account/mail/:id',
    authed((req, res, user) => {
      const account = store.getMailAccount(user.id, Number(req.params.id));
      if (!account) return res.redirect(303, '/account');
      const t = tOf(req);
      render(res, editAccountPage({ title: t('edit.titlePage'), t, user, csrf: csrfToken(req, res), account }));
    }),
  );

  router.post(
    '/account/mail/:id',
    authed((req, res, user) => {
      const account = store.getMailAccount(user.id, Number(req.params.id));
      if (!account) return res.redirect(303, '/account');
      const t = tOf(req);
      try {
        const { name, settings } = settingsFromForm(req.body ?? {}, account.settings);
        store.saveMailAccount(user.id, account.id, name, settings);
        onUserChanged(user.id);
        res.redirect(303, `/account?notice=${encodeURIComponent(t('notice.accountSaved', { name }))}`);
      } catch (err) {
        render(
          res,
          editAccountPage({ title: t('edit.titlePage'), t, user, csrf: csrfToken(req, res), account, error: translateError((err as Error).message, t) }),
          400,
        );
      }
    }),
  );

  router.post(
    '/account/mail/:id/delete',
    authed((req, res, user) => {
      store.deleteMailAccount(user.id, Number(req.params.id));
      onUserChanged(user.id);
      res.redirect(303, `/account?notice=${encodeURIComponent(tOf(req)('notice.accountDeleted'))}`);
    }),
  );

  router.post(
    '/account/mail/:id/test',
    authed(async (req, res, user) => {
      const t = tOf(req);
      const account = store.getMailAccount(user.id, Number(req.params.id));
      if (!account) return res.redirect(303, '/account');
      try {
        const result = await testAccount(account.settings, t);
        showAccount(req, res, user, { notice: `${account.name}: ${result}` });
      } catch (err) {
        const e = err as { message?: string; responseText?: string };
        showAccount(req, res, user, { error: `${account.name}: ${t('test.failed', { reason: e.responseText || e.message || '' })}` }, 400);
      }
    }),
  );

  router.post(
    '/account/grants/:id/revoke',
    authed((req, res, user) => {
      store.deleteGrant(user.id, Number(req.params.id));
      onUserChanged(user.id);
      res.redirect(303, `/account?notice=${encodeURIComponent(tOf(req)('notice.revoked'))}`);
    }),
  );

  router.post(
    '/account/lang',
    authed((req, res, user) => {
      const lang = ['', 'en', 'fr'].includes(String(req.body?.lang)) ? String(req.body?.lang) : '';
      store.setUserLang(user.id, lang);
      const t = translator(resolveLocale(config.lang, req.headers['accept-language'], lang));
      res.redirect(303, `/account?notice=${encodeURIComponent(t('notice.langSaved'))}`);
    }),
  );

  router.post(
    '/account/password',
    authed(async (req, res, user) => {
      const t = tOf(req);
      const current = typeof req.body?.current === 'string' ? req.body.current : '';
      if (!(await store.authenticate(user.username, current))) {
        return showAccount(req, res, user, { error: t('password.wrongCurrent') }, 400);
      }
      try {
        await store.setPassword(user.id, typeof req.body?.password === 'string' ? req.body.password : '');
      } catch (err) {
        return showAccount(req, res, user, { error: translateError((err as Error).message, t) }, 400);
      }
      store.deleteSessionsOfUser(user.id, parseCookies(req)[SESSION_COOKIE]);
      res.redirect(303, `/account?notice=${encodeURIComponent(t('password.changed'))}`);
    }),
  );

  // ---- administration -------------------------------------------------------------------------

  /** Route wrapper on top of `authed` that additionally requires an administrator. */
  const admined = (fn: (req: Request, res: Response, user: User) => unknown) =>
    authed((req, res, user) => {
      if (user.role === 'admin') return fn(req, res, user);
      const t = tOf(req);
      return render(
        res,
        messagePage({ title: t('msg.error'), t, user, csrf: csrfToken(req, res), heading: t('msg.rejected'), text: t('admin.required') }),
        403,
      );
    });

  const showAdmin = (req: Request, res: Response, user: User, extra: { error?: string; notice?: string } = {}, status = 200) => {
    const t = tOf(req);
    return render(
      res,
      adminPage({
        title: t('admin.title'),
        t,
        user,
        csrf: csrfToken(req, res),
        users: store.listUsers().map((u) => ({ ...u, accounts: store.listMailAccounts(u.id).length })),
        allowRegistration: allowRegistration(),
        registrationLocked,
        ...extra,
      }),
      status,
    );
  };

  /** Runs an action of the admin area and returns to it with the notice, or with the error. */
  const adminAction = (fn: (req: Request, user: User, t: Translator) => string | Promise<string>) =>
    admined(async (req, res, user) => {
      const t = tOf(req);
      try {
        res.redirect(303, `/admin?notice=${encodeURIComponent(await fn(req, user, t))}`);
      } catch (err) {
        showAdmin(req, res, user, { error: translateError((err as Error).message, t) }, 400);
      }
    });

  const targetUser = (id: unknown): User => {
    const target = store.getUser(Number(id));
    if (!target) throw new Error('User not found.');
    return target;
  };

  router.get(
    '/admin',
    admined((req, res, user) => {
      const notice = typeof req.query.notice === 'string' ? req.query.notice.slice(0, 300) : undefined;
      showAdmin(req, res, user, { notice });
    }),
  );

  router.post(
    '/admin/registration',
    adminAction((req, _user, t) => {
      if (registrationLocked) throw new Error('Self-registration is disabled by the server configuration.');
      const enable = req.body?.enabled === '1';
      store.setSetting('allow_registration', enable ? '1' : '0');
      return t(enable ? 'admin.regOpened' : 'admin.regClosed');
    }),
  );

  router.post(
    '/admin/users',
    adminAction(async (req, _user, t) => {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const created = await store.createUser(str(req.body?.username), password);
      return t('admin.userCreated', { name: created.username });
    }),
  );

  router.post(
    '/admin/users/:id/role',
    adminAction((req, _user, t) => {
      store.setUserRole(targetUser(req.params.id).id, req.body?.role === 'admin' ? 'admin' : 'user');
      return t('admin.roleUpdated');
    }),
  );

  router.post(
    '/admin/users/:id/delete',
    adminAction((req, user, t) => {
      const target = targetUser(req.params.id);
      if (target.id === user.id) throw new Error('You cannot delete your own account.');
      store.deleteUser(target.id);
      onUserChanged(target.id);
      return t('admin.userDeleted');
    }),
  );

  router.post(
    '/admin/password',
    adminAction(async (req, _user, t) => {
      const target = targetUser(req.body?.user_id);
      await store.setPassword(target.id, typeof req.body?.password === 'string' ? req.body.password : '');
      store.deleteSessionsOfUser(target.id);
      if (req.body?.revoke === '1') {
        store.deleteGrantsOfUser(target.id);
        onUserChanged(target.id);
      }
      return t('admin.passwordUpdated', { name: target.username });
    }),
  );

  return router;
}
