import type { ImapFlow } from 'imapflow';

/** Possible paths of a server-managed folder: as configured, and inside the personal namespace. */
export function folderCandidates(client: ImapFlow, folder: string | undefined): string[] {
  if (!folder) return [];
  const prefix = client.namespace?.prefix ?? '';
  const names = [folder.toLowerCase()];
  if (prefix && !folder.toLowerCase().startsWith(prefix.toLowerCase())) names.push(`${prefix}${folder}`.toLowerCase());
  return names;
}

/** A configured folder with "/" between nested names, written with the delimiter of the server. */
export function nestedFolder(client: ImapFlow, folder: string): string {
  return folder.split('/').filter(Boolean).join(client.namespace?.delimiter || '/');
}

/** True if the folder lies below the path, so that renaming or deleting the path would affect it. */
export function isBelow(client: ImapFlow, folder: string, path: string): boolean {
  const delimiter = client.namespace?.delimiter || '/';
  const parent = `${path.toLowerCase()}${path.endsWith(delimiter) ? '' : delimiter}`;
  return folderCandidates(client, folder).some((candidate) => candidate.startsWith(parent));
}

export function isFolder(client: ImapFlow, folder: string | undefined, path: string | undefined): boolean {
  return Boolean(path) && folderCandidates(client, folder).includes(path!.toLowerCase());
}

/**
 * Finds an existing server-managed folder, or creates it when `create` is set (inside the personal
 * namespace if the server requires one). Returns undefined if it does not exist and is not created.
 */
export async function resolveFolder(client: ImapFlow, folder: string, create: boolean): Promise<string | undefined> {
  const wanted = folderCandidates(client, folder);
  const existing = (await client.list()).find((box) => wanted.includes(box.path.toLowerCase()));
  if (existing || !create) return existing?.path;
  const prefix = client.namespace?.prefix ?? '';
  // Always use the server's spelling of the prefix. A configured "inbox.Notes" already lies
  // inside an "INBOX." namespace (folderCandidates compares case-insensitively), but imapflow's
  // mailboxCreate() checks the prefix case-sensitively and would turn it into
  // "INBOX.inbox.Notes", which the candidate lookup would then never find again.
  const inside = folder.toLowerCase().startsWith(prefix.toLowerCase());
  const path = `${prefix}${inside ? folder.slice(prefix.length) : folder}`;
  await client.mailboxCreate(path);
  return path;
}
