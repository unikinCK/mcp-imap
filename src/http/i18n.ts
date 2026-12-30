/**
 * Web UI translations. Only the human-facing HTTP interface is localized;
 * CLI output and MCP tool descriptions remain in English.
 */

export type Locale = 'en' | 'fr';

export const LOCALES: Locale[] = ['en', 'fr'];

/** A translator bound to one locale. Interpolates `{param}` placeholders; params must be pre-escaped by the caller. */
export interface Translator {
  locale: Locale;
  (key: string, params?: Record<string, string | number>): string;
}

const en: Record<string, string> = {
  'nav.logout': 'Log out',

  'login.title': 'Sign in',
  'login.heading': 'Sign in to mcp-imap',
  'signin.server': 'Server <code>{host}</code>',
  'signin.connect': 'Sign in to connect <strong>{client}</strong> to your mailboxes.',
  'signin.hint': 'Use your mcp-imap account (created by the server administrator), not the password of your email account.',
  'field.username': 'Username',
  'field.password': 'Password',
  'login.submit': 'Sign in',
  'login.noAccount': 'No account yet? <a href="{href}">Create one</a>.',
  'login.invalid': 'Invalid username or password.',

  'register.title': 'Create account',
  'register.heading': 'Create an mcp-imap account',
  'register.password': 'Password (min. 10 characters)',
  'register.repeat': 'Repeat password',
  'register.submit': 'Create account',
  'register.already': 'Already registered? <a href="{href}">Sign in</a>.',
  'register.mismatch': 'Passwords do not match.',

  'consent.title': 'Authorize',
  'consent.heading': 'Authorize access',
  'consent.intro': '<strong>{client}</strong> wants to access your mailboxes.',
  'consent.redirect': 'After approval you will be redirected to <code>{host}</code>.',
  'consent.noAccount': 'You have not added a mail account yet. <a href="/account">Add one</a> first, or approve now and add it later.',
  'consent.permissions': 'Permissions',
  'consent.previous': 'This application was connected before. The permissions it had last are preselected.',
  'consent.note': 'The permission level of each mail account still applies on top of this (see your account page).',
  'consent.allow': 'Allow',
  'consent.deny': 'Deny',
  'consent.expiredTitle': 'Authorization request expired',
  'consent.expiredText': 'Please start the connection from your MCP client again.',
  'consent.expiredRetry': 'Authorization request expired. Please start again from your MCP client.',

  'scope.mail:read': 'Read mailboxes, messages and attachments',
  'scope.mail:organize':
    'Organize without deleting: flag, copy and move messages (moves are verified before the original is removed), create and rename folders, save drafts',
  'scope.mail:delete': 'Delete messages and folders',
  'scope.mail:send': 'Send emails in your name',

  'access.read.title': 'Read only',
  'access.read.text': 'Messages can be listed, searched and read. Nothing is changed.',
  'access.organize.title': 'Organize',
  'access.organize.text':
    'Additionally flag, copy and move messages (verified), create/rename folders, save drafts. No deleting, no sending.',
  'access.organize-send.title': 'Organize + send',
  'access.organize-send.text': 'Like Organize, plus sending emails. No deleting.',
  'access.full.title': 'Full access',
  'access.full.text': 'Everything, including deleting messages and folders.',

  'account.title': 'Account',
  'account.heading': 'Your MCP server',
  'account.managed': 'Your administrator manages the mail accounts, the permissions and the password of this user.',
  'account.addUrl': 'Add this URL as a remote MCP server / custom connector in Claude or another MCP client:',
  'account.mode': 'Server mode: <strong>{mode}</strong>.',
  'mode.read-only': 'read-only',
  'mode.read-write': 'read-write',
  'account.permsExplain':
    'Permissions work in two layers: each <strong>mail account</strong> has an upper limit (change it with\n<em>Edit</em>), and each <strong>connected application</strong> gets the permissions you tick when connecting it. An\napp can never do more than both allow. To change an app’s permissions, revoke it below and connect it again.',
  'account.mailAccounts': 'Mail accounts',
  'account.addMailAccount': 'Add mail account',
  'account.connectedApps': 'Connected applications',
  'account.changePassword': 'Change password',
  'account.language': 'Language',
  'lang.auto': 'Automatic',
  'lang.name.en': 'English',
  'lang.name.fr': 'French',
  'lang.autoHint':
    'Automatic uses the language set for this server. If none is set, your browser decides; if it asks for none of the available languages ({locales}), English is used.',
  'notice.langSaved': 'Language saved.',
  'account.noAccounts': 'No mail accounts yet.',
  'account.noApps': 'No applications connected.',
  'account.colName': 'Name / permissions',
  'account.colLogin': 'Login',
  'account.colApp': 'Application',
  'account.colPerms': 'Permissions',
  'account.since': 'since {date}',
  'account.lastRefresh': ', last refresh {date}',

  'edit.title': 'Edit {name}',
  'edit.titlePage': 'Edit account',

  'form.accountName': 'Account name',
  'form.accountNameHint': 'Letters, digits, dot, dash, underscore. Used as <code>account</code> argument in tools.',
  'form.smtpLegend': 'SMTP (optional, for sending)',
  'form.host': 'Host',
  'form.port': 'Port',
  'form.imapTls': 'Use TLS (port 993). Without it, STARTTLS is used when offered.',
  'form.smtpTls': 'Use TLS (port 465). Without it, STARTTLS is used (port 587).',
  'form.passwordKeep': ' <span class="muted">(leave empty to keep)</span>',
  'form.selfSigned': 'Accept self-signed certificates',
  'form.smtpUserHint': ' <span class="muted">(empty = IMAP username)</span>',
  'form.smtpPasswordHintNew': ' <span class="muted">(empty = IMAP password)</span>',
  'form.smtpPasswordHintEdit': ' <span class="muted">(empty = keep / IMAP password)</span>',
  'form.from': 'From address',
  'form.saveToSent': 'Save sent messages to the Sent folder (disable for Gmail)',
  'form.mailboxPerms': 'Permissions for this mailbox',
  'form.mailboxPermsHint':
    'The most any connected app may do with this mailbox. Apps get the smaller of this level and the\npermissions you grant when connecting them. Every change is recorded in the “MCP Log” folder.',
  'form.addBtn': 'Add account',

  'btn.save': 'Save',
  'btn.test': 'Test',
  'btn.edit': 'Edit',
  'btn.delete': 'Delete',
  'btn.revoke': 'Revoke',
  'btn.cancel': 'Cancel',

  'password.current': 'Current password',
  'password.new': 'New password (min. 10 characters)',
  'password.change': 'Change password',
  'password.wrongCurrent': 'Current password is wrong.',
  'password.changed': 'Password changed. Other sessions were signed out.',

  'msg.error': 'Error',
  'msg.rejected': 'Request rejected',
  'msg.invalidCsrf': 'Invalid or missing form token. Please go back, reload the page and try again.',
  'msg.wentWrong': 'Something went wrong',

  'notice.accountAdded': 'Account "{name}" added.',
  'notice.accountSaved': 'Account "{name}" saved.',
  'notice.accountDeleted': 'Account deleted.',
  'notice.revoked': 'Access revoked.',

  'test.imapOk': 'IMAP login successful ({count} mailboxes).',
  'test.smtpOk': 'SMTP login successful.',
  'test.failed': 'connection failed – {reason}',

  'formerr.invalidName': 'Invalid account name.',
  'formerr.imapRequired': 'IMAP host, username and password are required.',

  'err.username': 'Username must be 2-100 characters: letters, digits and . _ @ + -',
  'err.password': 'Password must be at least {min} characters long.',
  'err.userExists': 'User "{name}" already exists.',
  'err.accountExists': 'An account named "{name}" already exists.',
  'err.accountNotFound': 'Mail account not found.',

  'nav.admin': 'Administration',

  'setup.title': 'Initial setup',
  'setup.heading': 'Create the administrator account',
  'setup.intro':
    'No user exists yet. The first account becomes the administrator, who manages users and self-registration.',
  'setup.code': 'Setup code',
  'setup.codeHint': 'The server wrote this code to its log.',
  'setup.submit': 'Create administrator',
  'setup.done': 'Administrator account created. Manage users and self-registration under “Administration”.',
  'setup.wrongCode': 'The setup code is wrong. Please use the latest code from the server log.',

  'role.admin': 'Administrator',
  'role.user': 'User',

  'admin.title': 'Administration',
  'admin.required': 'Administrator access required.',
  'admin.registration': 'Self-registration',
  'admin.regState': 'Current state: <strong>{state}</strong>.',
  'admin.open': 'open',
  'admin.closed': 'closed',
  'admin.regHint': 'When open, anyone who can reach this server can create an account from the login page.',
  'admin.regLocked': 'Set by the server configuration (<code>MCP_IMAP_ALLOW_REGISTRATION=false</code>).',
  'admin.regOpen': 'Open self-registration',
  'admin.regClose': 'Close self-registration',
  'admin.regOpened': 'Self-registration opened.',
  'admin.regClosed': 'Self-registration closed.',
  'admin.users': 'Users',
  'admin.colUser': 'User / role',
  'admin.colCreated': 'Created',
  'admin.you': '(you)',
  'admin.inactive': 'deactivated',
  'admin.makeAdmin': 'Make administrator',
  'admin.makeUser': 'Make regular user',
  'admin.roleHint':
    'Administrators can set a new password for every user and could then sign in as that user and use their mail accounts.',
  'admin.addUser': 'Add user',
  'admin.user': 'User',
  'admin.resetPassword': 'Reset a password',
  'admin.setPassword': 'Set password',
  'admin.resetHint':
    'The user is signed out of the web interface. Connected applications keep their access unless you disconnect them.',
  'admin.revokeApps': 'Also disconnect all applications of this user',
  'admin.userCreated': 'User "{name}" created.',
  'admin.userDeleted': 'User deleted.',
  'admin.roleUpdated': 'Role updated.',
  'admin.passwordUpdated': 'Password updated for "{name}".',

  'err.lastAdminDemote': 'The last administrator cannot be demoted.',
  'err.lastAdminDelete': 'The last administrator cannot be deleted.',
  'err.inactiveAdmin': 'A deactivated user cannot become an administrator.',
  'err.deleteSelf': 'You cannot delete your own account.',
  'err.userNotFound': 'User not found.',
  'err.regLocked': 'Self-registration is disabled by the server configuration.',
};

const fr: Record<string, string> = {
  'nav.logout': 'Se déconnecter',

  'login.title': 'Connexion',
  'login.heading': 'Connexion à mcp-imap',
  'signin.server': 'Serveur <code>{host}</code>',
  'signin.connect': 'Connectez-vous pour relier <strong>{client}</strong> à vos boîtes mail.',
  'signin.hint':
    'Utilisez votre compte mcp-imap (créé par l’administrateur du serveur), pas le mot de passe de votre adresse e-mail.',
  'field.username': 'Nom d’utilisateur',
  'field.password': 'Mot de passe',
  'login.submit': 'Se connecter',
  'login.noAccount': 'Pas encore de compte ? <a href="{href}">Créez-en un</a>.',
  'login.invalid': 'Nom d’utilisateur ou mot de passe incorrect.',

  'register.title': 'Créer un compte',
  'register.heading': 'Créer un compte mcp-imap',
  'register.password': 'Mot de passe (10 caractères minimum)',
  'register.repeat': 'Répéter le mot de passe',
  'register.submit': 'Créer le compte',
  'register.already': 'Déjà inscrit ? <a href="{href}">Connectez-vous</a>.',
  'register.mismatch': 'Les mots de passe ne correspondent pas.',

  'consent.title': 'Autoriser',
  'consent.heading': 'Autoriser l’accès',
  'consent.intro': '<strong>{client}</strong> souhaite accéder à vos boîtes mail.',
  'consent.redirect': 'Après approbation, vous serez redirigé vers <code>{host}</code>.',
  'consent.noAccount':
    'Vous n’avez pas encore ajouté de compte mail. <a href="/account">Ajoutez-en un</a> d’abord, ou approuvez maintenant et ajoutez-le plus tard.',
  'consent.permissions': 'Permissions',
  'consent.previous': 'Cette application a déjà été connectée. Les permissions qu’elle avait en dernier sont présélectionnées.',
  'consent.note': 'Le niveau de permission de chaque compte mail s’applique toujours par-dessus (voir votre page de compte).',
  'consent.allow': 'Autoriser',
  'consent.deny': 'Refuser',
  'consent.expiredTitle': 'Demande d’autorisation expirée',
  'consent.expiredText': 'Relancez la connexion depuis votre client MCP.',
  'consent.expiredRetry': 'Demande d’autorisation expirée. Relancez la connexion depuis votre client MCP.',

  'scope.mail:read': 'Lire les boîtes mail, les messages et les pièces jointes',
  'scope.mail:organize':
    'Organiser sans supprimer : marquer, copier et déplacer des messages (les déplacements sont vérifiés avant suppression de l’original), créer et renommer des dossiers, enregistrer des brouillons',
  'scope.mail:delete': 'Supprimer des messages et des dossiers',
  'scope.mail:send': 'Envoyer des e-mails en votre nom',

  'access.read.title': 'Lecture seule',
  'access.read.text': 'Les messages peuvent être listés, recherchés et lus. Rien n’est modifié.',
  'access.organize.title': 'Organiser',
  'access.organize.text':
    'En plus : marquer, copier et déplacer des messages (vérifié), créer/renommer des dossiers, enregistrer des brouillons. Pas de suppression, pas d’envoi.',
  'access.organize-send.title': 'Organiser + envoyer',
  'access.organize-send.text': 'Comme Organiser, plus l’envoi d’e-mails. Pas de suppression.',
  'access.full.title': 'Accès complet',
  'access.full.text': 'Tout, y compris la suppression de messages et de dossiers.',

  'account.title': 'Compte',
  'account.managed': 'Votre administrateur gère les comptes mail, les autorisations et le mot de passe de cet utilisateur.',
  'account.heading': 'Votre serveur MCP',
  'account.addUrl': 'Ajoutez cette URL comme serveur MCP distant / connecteur personnalisé dans Claude ou un autre client MCP :',
  'account.mode': 'Mode du serveur : <strong>{mode}</strong>.',
  'mode.read-only': 'lecture seule',
  'mode.read-write': 'lecture-écriture',
  'account.permsExplain':
    'Les permissions fonctionnent en deux couches : chaque <strong>compte mail</strong> a un plafond (modifiable via\n<em>Modifier</em>), et chaque <strong>application connectée</strong> reçoit les permissions que vous cochez lors de\nsa connexion. Une application ne peut jamais faire plus que ce que les deux autorisent. Pour changer les\npermissions d’une application, révoquez-la ci-dessous puis reconnectez-la.',
  'account.mailAccounts': 'Comptes mail',
  'account.addMailAccount': 'Ajouter un compte mail',
  'account.connectedApps': 'Applications connectées',
  'account.changePassword': 'Changer le mot de passe',
  'account.language': 'Langue',
  'lang.auto': 'Automatique',
  'lang.name.en': 'anglais',
  'lang.name.fr': 'français',
  'lang.autoHint':
    '« Automatique » utilise la langue définie pour ce serveur. Si aucune n’est définie, votre navigateur décide ; s’il ne demande aucune des langues disponibles ({locales}), l’anglais est utilisé.',
  'notice.langSaved': 'Langue enregistrée.',
  'account.noAccounts': 'Aucun compte mail pour le moment.',
  'account.noApps': 'Aucune application connectée.',
  'account.colName': 'Nom / permissions',
  'account.colLogin': 'Identifiant',
  'account.colApp': 'Application',
  'account.colPerms': 'Permissions',
  'account.since': 'depuis le {date}',
  'account.lastRefresh': ', dernier rafraîchissement le {date}',

  'edit.title': 'Modifier {name}',
  'edit.titlePage': 'Modifier le compte',

  'form.accountName': 'Nom du compte',
  'form.accountNameHint':
    'Lettres, chiffres, point, tiret, tiret bas. Utilisé comme argument <code>account</code> dans les outils.',
  'form.smtpLegend': 'SMTP (facultatif, pour l’envoi)',
  'form.host': 'Serveur',
  'form.port': 'Port',
  'form.imapTls': 'Utiliser TLS (port 993). Sinon, STARTTLS est utilisé si le serveur le propose.',
  'form.smtpTls': 'Utiliser TLS (port 465). Sinon, STARTTLS est utilisé (port 587).',
  'form.passwordKeep': ' <span class="muted">(laisser vide pour conserver)</span>',
  'form.selfSigned': 'Accepter les certificats auto-signés',
  'form.smtpUserHint': ' <span class="muted">(vide = identifiant IMAP)</span>',
  'form.smtpPasswordHintNew': ' <span class="muted">(vide = mot de passe IMAP)</span>',
  'form.smtpPasswordHintEdit': ' <span class="muted">(vide = conserver / mot de passe IMAP)</span>',
  'form.from': 'Adresse d’expédition',
  'form.saveToSent': 'Enregistrer les messages envoyés dans le dossier Sent (à désactiver pour Gmail)',
  'form.mailboxPerms': 'Permissions pour cette boîte mail',
  'form.mailboxPermsHint':
    'Le maximum qu’une application connectée puisse faire avec cette boîte mail. Les applications reçoivent le\nplus restrictif entre ce niveau et les permissions accordées lors de leur connexion. Toute action est\nconsignée dans le dossier « MCP Log ».',
  'form.addBtn': 'Ajouter le compte',

  'btn.save': 'Enregistrer',
  'btn.test': 'Tester',
  'btn.edit': 'Modifier',
  'btn.delete': 'Supprimer',
  'btn.revoke': 'Révoquer',
  'btn.cancel': 'Annuler',

  'password.current': 'Mot de passe actuel',
  'password.new': 'Nouveau mot de passe (10 caractères minimum)',
  'password.change': 'Changer le mot de passe',
  'password.wrongCurrent': 'Le mot de passe actuel est incorrect.',
  'password.changed': 'Mot de passe modifié. Les autres sessions ont été déconnectées.',

  'msg.error': 'Erreur',
  'msg.rejected': 'Requête refusée',
  'msg.invalidCsrf': 'Jeton de formulaire manquant ou invalide. Veuillez revenir en arrière, recharger la page et réessayer.',
  'msg.wentWrong': 'Une erreur est survenue',

  'notice.accountAdded': 'Compte « {name} » ajouté.',
  'notice.accountSaved': 'Compte « {name} » enregistré.',
  'notice.accountDeleted': 'Compte supprimé.',
  'notice.revoked': 'Accès révoqué.',

  'test.imapOk': 'Connexion IMAP réussie ({count} boîtes mail).',
  'test.smtpOk': 'Connexion SMTP réussie.',
  'test.failed': 'échec de connexion – {reason}',

  'formerr.invalidName': 'Nom de compte invalide.',
  'formerr.imapRequired': 'Serveur IMAP, identifiant et mot de passe requis.',

  'err.username': 'Le nom d’utilisateur doit contenir 2 à 100 caractères : lettres, chiffres et . _ @ + -',
  'err.password': 'Le mot de passe doit contenir au moins {min} caractères.',
  'err.userExists': 'L’utilisateur « {name} » existe déjà.',
  'err.accountExists': 'Un compte nommé « {name} » existe déjà.',
  'err.accountNotFound': 'Compte mail introuvable.',

  'nav.admin': 'Administration',

  'setup.title': 'Configuration initiale',
  'setup.heading': 'Créer le compte administrateur',
  'setup.intro':
    'Aucun utilisateur n’existe encore. Le premier compte devient l’administrateur, qui gère les utilisateurs et l’inscription libre.',
  'setup.code': 'Code de configuration',
  'setup.codeHint': 'Le serveur a écrit ce code dans son journal.',
  'setup.submit': 'Créer l’administrateur',
  'setup.done': 'Compte administrateur créé. Gérez les utilisateurs et l’inscription libre sous « Administration ».',
  'setup.wrongCode': 'Le code de configuration est incorrect. Utilisez le dernier code du journal du serveur.',

  'role.admin': 'Administrateur',
  'role.user': 'Utilisateur',

  'admin.title': 'Administration',
  'admin.required': 'Accès réservé aux administrateurs.',
  'admin.registration': 'Inscription libre',
  'admin.regState': 'État actuel : <strong>{state}</strong>.',
  'admin.open': 'ouverte',
  'admin.closed': 'fermée',
  'admin.regHint':
    'Lorsqu’elle est ouverte, toute personne pouvant accéder à ce serveur peut créer un compte depuis la page de connexion.',
  'admin.regLocked': 'Définie par la configuration du serveur (<code>MCP_IMAP_ALLOW_REGISTRATION=false</code>).',
  'admin.regOpen': 'Ouvrir l’inscription libre',
  'admin.regClose': 'Fermer l’inscription libre',
  'admin.regOpened': 'Inscription libre ouverte.',
  'admin.regClosed': 'Inscription libre fermée.',
  'admin.users': 'Utilisateurs',
  'admin.colUser': 'Utilisateur / rôle',
  'admin.colCreated': 'Création',
  'admin.you': '(vous)',
  'admin.inactive': 'désactivé',
  'admin.makeAdmin': 'Nommer administrateur',
  'admin.makeUser': 'Retirer le rôle d’administrateur',
  'admin.roleHint':
    'Les administrateurs peuvent définir un nouveau mot de passe pour chaque utilisateur, puis se connecter à sa place et utiliser ses comptes mail.',
  'admin.addUser': 'Ajouter un utilisateur',
  'admin.user': 'Utilisateur',
  'admin.resetPassword': 'Réinitialiser un mot de passe',
  'admin.setPassword': 'Définir le mot de passe',
  'admin.resetHint':
    'L’utilisateur est déconnecté de l’interface web. Les applications connectées conservent leur accès, sauf si vous les déconnectez.',
  'admin.revokeApps': 'Déconnecter aussi toutes les applications de cet utilisateur',
  'admin.userCreated': 'Utilisateur « {name} » créé.',
  'admin.userDeleted': 'Utilisateur supprimé.',
  'admin.roleUpdated': 'Rôle mis à jour.',
  'admin.passwordUpdated': 'Mot de passe de « {name} » mis à jour.',

  'err.lastAdminDemote': 'Le dernier administrateur ne peut pas être rétrogradé.',
  'err.lastAdminDelete': 'Le dernier administrateur ne peut pas être supprimé.',
  'err.inactiveAdmin': 'Un utilisateur désactivé ne peut pas devenir administrateur.',
  'err.deleteSelf': 'Vous ne pouvez pas supprimer votre propre compte.',
  'err.userNotFound': 'Utilisateur introuvable.',
  'err.regLocked': 'L’inscription libre est désactivée par la configuration du serveur.',
};

export const DICTS: Record<Locale, Record<string, string>> = { en, fr };

export function translator(locale: Locale): Translator {
  const dict = DICTS[locale] ?? DICTS.en;
  const t = ((key: string, params?: Record<string, string | number>) => {
    let text = dict[key] ?? DICTS.en[key] ?? key;
    if (params) {
      // Callback so interpolation values are inserted literally; a plain string replacement
      // would interpret `$&` and `$$` in values such as OAuth client names.
      for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, () => String(value));
    }
    return text;
  }) as Translator;
  t.locale = locale;
  return t;
}

/**
 * Resolves the locale of a request, in order of precedence:
 * 1. `userLang` – the logged-in user's choice from the account page ('en' or 'fr', '' = not set)
 * 2. `serverLang` – `MCP_IMAP_LANG` (`en`, `fr` or `auto`, default `auto`)
 * 3. with `auto` the browser's `Accept-Language` header decides, falling back to English.
 */
export function resolveLocale(serverLang: string, acceptLanguage: string | undefined, userLang?: string): Locale {
  const user = (userLang ?? '').trim().toLowerCase();
  if (user === 'en' || user === 'fr') return user;
  const setting = (serverLang || 'auto').trim().toLowerCase();
  if (setting === 'en' || setting === 'fr') return setting;
  // Accept-Language entries with their quality weights; q=0 means explicitly unacceptable.
  // The stable sort keeps the header order between entries of equal weight.
  const entries = (acceptLanguage ?? '')
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.split(';').map((s) => s.trim());
      let q = 1;
      for (const p of params) {
        const m = p.toLowerCase().match(/^q=([0-9]*\.?[0-9]+)$/);
        if (m) q = Number.parseFloat(m[1]);
      }
      return { tag: (tag ?? '').toLowerCase(), q: Number.isFinite(q) ? q : 0 };
    })
    .filter((e) => e.tag && e.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of entries) {
    const base = tag.split('-')[0];
    if (LOCALES.includes(base as Locale)) return base as Locale;
  }
  return 'en';
}

/**
 * Maps messages thrown by shared code (store, form parsing) to the UI language.
 * Unknown messages — typically errors from the remote mail server — are returned unchanged.
 */
export function translateError(message: string, t: Translator): string {
  const patterns: [RegExp, (m: RegExpMatchArray) => string][] = [
    [/^Username must be 2-100 characters: letters, digits and \. _ @ \+ -$/, () => t('err.username')],
    [/^Password must be at least (\d+) characters long\.$/, (m) => t('err.password', { min: m[1] })],
    [/^User "(.*)" already exists\.$/, (m) => t('err.userExists', { name: m[1] })],
    [/^An account named "(.*)" already exists\.$/, (m) => t('err.accountExists', { name: m[1] })],
    [/^The last administrator cannot be demoted\.$/, () => t('err.lastAdminDemote')],
    [/^The last administrator cannot be deleted\.$/, () => t('err.lastAdminDelete')],
    [/^A deactivated user cannot become an administrator\.$/, () => t('err.inactiveAdmin')],
    [/^You cannot delete your own account\.$/, () => t('err.deleteSelf')],
    [/^User not found\.$/, () => t('err.userNotFound')],
    [/^Self-registration is disabled by the server configuration\.$/, () => t('err.regLocked')],
    [/^Mail account not found\.$/, () => t('err.accountNotFound')],
    [/^Invalid account name\.$/, () => t('formerr.invalidName')],
    [/^IMAP host, username and password are required\.$/, () => t('formerr.imapRequired')],
    [/^Passwords do not match\.$/, () => t('register.mismatch')],
    [/^Authorization request expired\. Please start again from your MCP client\.$/, () => t('consent.expiredRetry')],
  ];
  for (const [re, translate] of patterns) {
    const m = message.match(re);
    if (m) return translate(m);
  }
  return message;
}
