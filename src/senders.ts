import { domainToASCII } from 'node:url';
import type { MessageAddressObject } from 'imapflow';
import addressparser from 'nodemailer/lib/addressparser/index.js';
import type { AccountConfig } from './config.js';
import { ToolError } from './imap.js';
import { formatAddress } from './messages.js';

export interface Sender {
  name: string;
  address: string;
}

/** The message that is being answered, as far as it decides the sender. */
export interface AnsweredMessage {
  from?: MessageAddressObject[];
  to?: MessageAddressObject[];
  cc?: MessageAddressObject[];
  /** It lies in the Sent mailbox. */
  sent: boolean;
}

/** The single address in "Name <address>", or undefined. */
export function parseSender(value: string): Sender | undefined {
  const entries = addressparser(value, { flatten: true });
  const [entry] = entries;
  if (entries.length !== 1 || !entry?.address || !/^[^\s@]+@[^\s@]+$/.test(entry.address)) return undefined;
  return { name: entry.name ?? '', address: entry.address };
}

/**
 * domainToASCII parses its input like the host of a URL: it cuts "example.com/x" down to "example.com"
 * and decodes "%2E". Anything that is not a plain domain name is therefore compared as it is.
 */
function normalizeDomain(domain: string): string {
  const name = domain.trim();
  return (/^[\p{L}\p{M}\p{N}._-]+$/u.test(name) && domainToASCII(name)) || name.toLowerCase();
}

function normalize(address: string): string {
  const at = address.lastIndexOf('@');
  return at < 0 ? address.toLowerCase() : `${address.slice(0, at).toLowerCase()}@${normalizeDomain(address.slice(at + 1))}`;
}

const same = (a: string, b: string): boolean => normalize(a) === normalize(b);

/** The configured senders, the default one first. */
export function listedSenders(account: AccountConfig): Sender[] {
  return [account.smtp?.from ?? account.imap.user, ...(account.smtp?.senders ?? [])].flatMap((value) => parseSender(value) ?? []);
}

/** Compares the whole part behind the "@": neither a parent nor a child domain is included. */
function inDomains(account: AccountConfig, address: string): boolean {
  // The address can come from the message being answered, so it has not passed parseSender.
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) return false;
  const domain = normalizeDomain(address.slice(address.lastIndexOf('@') + 1));
  return (account.smtp?.senderDomains ?? []).some((allowed) => normalizeDomain(allowed) === domain);
}

/** The configured sender with this address; the name decides between several. */
function listed(account: AccountConfig, address: string, name = ''): Sender | undefined {
  const matches = listedSenders(account).filter((s) => same(s.address, address));
  return matches.find((s) => s.name === name) ?? matches[0];
}

function permitted(account: AccountConfig, wanted: Sender): Sender | undefined {
  const known = listed(account, wanted.address, wanted.name);
  if (known || !inDomains(account, wanted.address)) return known;
  return { name: wanted.name || (listedSenders(account)[0]?.name ?? ''), address: wanted.address };
}

/** A message from an address below a sender domain is our own only in Sent: others may have an address there, too. */
export function isOwnMessage(account: AccountConfig, message: AnsweredMessage): boolean {
  const address = message.from?.length === 1 ? message.from[0]!.address : undefined;
  return Boolean(address && (listed(account, address) || (message.sent && inDomains(account, address))));
}

function answeringSender(account: AccountConfig, message: AnsweredMessage): Sender | undefined {
  if (isOwnMessage(account, message)) {
    const from = message.from![0]!;
    return permitted(account, { name: from.name ?? '', address: from.address! });
  }
  const recipients = [...(message.to ?? []), ...(message.cc ?? [])].flatMap((a) => a.address ?? []);
  for (const address of recipients) {
    const known = listed(account, address);
    if (known) return known;
  }
  const [below, ...others] = recipients.filter((a) => inDomains(account, a));
  return below && others.every((a) => same(a, below)) ? permitted(account, { name: '', address: below }) : undefined;
}

/** Everything an account may send as, for a person or an agent that has to choose. */
export function describeSenders(account: AccountConfig): string {
  return [...listedSenders(account).map(formatAddress), ...(account.smtp?.senderDomains ?? []).map((domain) => `any address @${domain}`)]
    .map((line) => `- ${line}`)
    .join('\n');
}

/**
 * The sender of a new message: the wanted one if the account may use it; without a wish the one
 * the answered message was sent to, and otherwise the default (undefined).
 */
export function chooseSender(account: AccountConfig, wanted?: string, answered?: AnsweredMessage): Sender | undefined {
  if (wanted === undefined) return answered ? answeringSender(account, answered) : undefined;
  const parsed = parseSender(wanted);
  if (!parsed) throw new ToolError(`Nothing was sent or saved. "${wanted}" is not a single eMail address.`);
  const sender = permitted(account, parsed);
  if (sender) return sender;
  throw new ToolError(
    `Nothing was sent or saved. This account may not send as "${parsed.address}". Possible senders:\n${describeSenders(account)}`,
  );
}
