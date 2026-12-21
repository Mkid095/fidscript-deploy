import { NextResponse } from 'next/server';
import crypto from 'node:crypto';

import { requireMailbox } from '@/lib/auth/require';
import {
  avatarUrl,
  getAvatarRecord,
  removeAvatar,
  saveAvatar,
} from '@/lib/avatars';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * The mailbox's profile picture.
 *
 *   GET  /api/avatar?email=…  — the picture's bytes, public: a signature in
 *        someone else's inbox points here, so no sign-in is asked.
 *        A mailbox that has no picture of its own falls back to its
 *        Gravatar — the one image that is keyed by an email address across
 *        the internet (the MD5 of the lowercase address; nothing leaves
 *        this machine but that hash). Without either, a 404.
 *   GET  /api/avatar          — the same, but *this* mailbox's picture,
 *        read off the session; the app's own screens use this.
 *   POST /api/avatar          — sign in, multipart `file`; stores the
 *                                picture and answers with its public URL.
 *   DELETE /api/avatar        — sign in; removes the picture.
 */

/** The Gravatar's "no image" answer: a 404, not a generated identicon. */
const GRAVATAR_FALLBACK = 'd=404';

async function gravatarBytes(email: string): Promise<{ bytes: Buffer; mime: string } | null> {
  const md5 = crypto.createHash('md5').update(email.toLowerCase().trim()).digest('hex');
  try {
    const upstream = await fetch(
      `https://secure.gravatar.com/avatar/${md5}?${GRAVATAR_FALLBACK}&s=200`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (!upstream.ok) return null;
    // The Gravatar's own type: the picture is whatever the holder registered,
    // PNG or JPEG, so the bytes' type is the answer's, not ours.
    const mime = upstream.headers.get('content-type') ?? 'image/png';
    return { bytes: Buffer.from(await upstream.arrayBuffer()), mime };
  } catch {
    return null; // upstream unreachable: the picture is simply not there
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const email = (url.searchParams.get('email') ?? '').toLowerCase();
  let whose = email;
  if (!whose) {
    const context = await requireMailbox(request);
    if (!context) {
      return NextResponse.json({ error: 'Whose picture?' }, { status: 401 });
    }
    whose = context.session.email.toLowerCase();
  }
  try {
    const record = await getAvatarRecord(whose);
    if (record) {
      const bytes = await fs.readFile(
        path.resolve(process.cwd(), 'data', 'avatars', record.file),
      ).catch(() => null);
      if (bytes) {
        return new NextResponse(bytes, {
          headers: {
            'Content-Type': record.mime,
            // Short: replacing a picture should reach the inboxes that
            // hotlink it soon, not in an hour.
            'Cache-Control': 'public, max-age=300',
          },
        });
      }
    }
    // No picture of its own: the Gravatar, when that address has one.
    const gravatar = await gravatarBytes(whose);
    if (gravatar) {
      return new NextResponse(new Uint8Array(gravatar.bytes), {
        headers: {
          'Content-Type': gravatar.mime,
          // Gravatars change rarely; a short cache keeps the probes that
          // fill in senders' faces from hammering the upstream service.
          'Cache-Control': 'public, max-age=300',
          'X-Avatar-Source': 'gravatar',
        },
      });
    }
    return NextResponse.json({ error: 'No picture for this mailbox.' }, { status: 404 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const context = await requireMailbox(request);
  if (!context) {
    return NextResponse.json({ error: 'Sign in to your mailbox.' }, { status: 401 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: 'The picture is sent as a file upload.' }, { status: 400 });
  }
  const file = form.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'A picture is expected in the file field.' }, { status: 400 });
  }
  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    const record = await saveAvatar(context.session.email, bytes, file.type || 'application/octet-stream');
    return NextResponse.json({ ok: true, url: avatarUrl(record.email), mime: record.mime, size: record.size });
  } catch (err) {
    const message = (err as Error).message;
    const status = /picture|MB/.test(message) ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function DELETE(request: Request) {
  const context = await requireMailbox(request);
  if (!context) {
    return NextResponse.json({ error: 'Sign in to your mailbox.' }, { status: 401 });
  }
  try {
    await removeAvatar(context.session.email);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
