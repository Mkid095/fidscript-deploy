import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { db } from '@/lib/db';
import { baseUrl } from '@/lib/env';

/**
 * Profile pictures, the app's own.
 *
 * No mail protocol carries a sender's face, so the picture a mailbox chose
 * is kept here — one row per address, the bytes on disk under
 * <app root>/data/avatars, the same CWD convention the database file uses.
 * The image is served publicly so a signature can point at it: that is how
 * a picture travels with the mail itself.
 */

const ALLOWED: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** The largest picture the signature can sensibly carry. */
export const AVATAR_MAX_BYTES = 1024 * 1024;

async function avatarDir(): Promise<string> {
  const dir = path.resolve(process.cwd(), 'data', 'avatars');
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/** The deterministic file name a mailbox's picture lives at. */
export function avatarFilename(email: string, mime: string): string {
  const digest = crypto.createHash('sha1').update(email.toLowerCase()).digest('hex').slice(0, 24);
  return `${digest}.${ALLOWED[mime] ?? 'img'}`;
}

export interface AvatarRecord {
  email: string;
  file: string;
  mime: string;
  size: number;
}

/** The mailbox's picture, if it has one. */
export async function getAvatarRecord(email: string): Promise<AvatarRecord | null> {
  const row = await db.mailAvatar.findUnique({ where: { email: email.toLowerCase() } });
  if (!row) return null;
  return { email: row.email, file: row.file, mime: row.mime, size: row.size };
}

/** The picture's public URL — absolute, so a mail client's browser can load it. */
export function avatarUrl(email: string): string {
  const origin = new URL(baseUrl()).origin;
  return `${origin}/api/avatar?email=${encodeURIComponent(email.toLowerCase())}`;
}

/**
 * Store a new picture. `bytes` is the upload, `mime` the declared type.
 * Returns the record; the file name is stable per address, so replacing a
 * picture keeps any signature that already points at it valid.
 */
export async function saveAvatar(email: string, bytes: Buffer, mime: string): Promise<AvatarRecord> {
  const ext = ALLOWED[mime];
  if (!ext) {
    throw new Error('A picture is a PNG, JPEG, WebP or GIF file.');
  }
  if (bytes.length > AVATAR_MAX_BYTES) {
    throw new Error('The picture is larger than 1 MB — a smaller one will load faster in an inbox.');
  }
  const lower = email.toLowerCase();
  const dir = await avatarDir();
  const file = avatarFilename(lower, mime);
  await fs.writeFile(path.join(dir, file), bytes);
  await db.mailAvatar.upsert({
    where: { email: lower },
    update: { file, mime, size: bytes.length },
    create: { email: lower, file, mime, size: bytes.length },
  });
  return { email: lower, file, mime, size: bytes.length };
}

/** Remove the picture and its file. Signatures that pointed at it 404 quietly. */
export async function removeAvatar(email: string): Promise<void> {
  const lower = email.toLowerCase();
  const row = await db.mailAvatar.findUnique({ where: { email: lower } });
  if (!row) return;
  await db.mailAvatar.delete({ where: { email: lower } });
  const dir = await avatarDir();
  await fs.unlink(path.join(dir, row.file)).catch(() => {
    /* the file is already gone */
  });
}
