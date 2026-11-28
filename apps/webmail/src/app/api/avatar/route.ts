import { NextResponse } from 'next/server';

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
 *   GET  /api/avatar          — the same, but *this* mailbox's picture,
 *        read off the session; the app's own screens use this.
 *   POST /api/avatar          — sign in, multipart `file`; stores the
 *                                picture and answers with its public URL.
 *   DELETE /api/avatar        — sign in; removes the picture.
 */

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
    if (!record) {
      return NextResponse.json({ error: 'No picture for this mailbox.' }, { status: 404 });
    }
    const bytes = await fs.readFile(
      path.resolve(process.cwd(), 'data', 'avatars', record.file),
    ).catch(() => null);
    if (!bytes) {
      return NextResponse.json({ error: 'No picture for this mailbox.' }, { status: 404 });
    }
    return new NextResponse(bytes, {
      headers: {
        'Content-Type': record.mime,
        // Short: replacing a picture should reach the inboxes that
        // hotlink it soon, not in an hour.
        'Cache-Control': 'public, max-age=300',
      },
    });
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
