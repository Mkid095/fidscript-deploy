import type { DocPage } from './types';

export const storage: DocPage = {
  slug: 'storage',
  title: 'Storage',
  description: 'The buckets a project holds, and the files in them.',
  group: 'Platform',
  blocks: [
    {
      paragraphs: [
        'A project may hold buckets — object storage for the files it serves or keeps. A bucket belongs to a provider: the platform’s own store, or an account the project connects — and the address a file gets out is shaped by which one it is in.',
        'The application’s own files, the ones a user uploads, belong in the project’s backend, where the permissions are enforced. This is the raw store, for the cases where you want exactly that.',
      ],
    },
    {
      heading: 'Buckets and files',
      code: [
        {
          label: 'The API',
          code: `POST   /api/v1/projects/:id/storage/buckets                    make one: { name, isPublic?, provider? }
GET    /api/v1/projects/:id/storage/buckets
DELETE /api/v1/projects/:id/storage/buckets/:bucketId           the empty ones; a full one is refused
GET    /api/v1/projects/:id/storage/buckets/:bucketId/files    ?prefix=&page=&limit=
POST   /api/v1/projects/:id/storage/buckets/:bucketId/files    the upload, the file in the body
DELETE /api/v1/projects/:id/storage/buckets/:bucketId/files/:fileId`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The flag says what it means, not what it does',
        body: 'A bucket made public is marked as such, and the mark is the truth of the intention — the policy that would open it to anyone is not set on the making of it, and the public address works on the reachability of the store, not on the mark. Mark it public, and know it is the store’s door that is the real one.',
      },
    },
    {
      heading: 'The addresses out',
      paragraphs: [
        'Two kinds of address a file goes out on. The signed one is the platform’s: it points at the file for the hours you ask for and then stops working, so the address never has to carry a credential — and it is the one a download walks, for as long as the signature lives. The public one is the open one: the address of the file in the store, with no signature on it, for the files that are meant to be reached by anyone.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/storage/buckets/:bucketId/presign    { key, expiresIn? } → the signed one, an hour
GET  /api/v1/projects/:id/storage/buckets/:bucketId/public-url  ?key= → the open one`,
        },
      ],
    },
    {
      heading: 'The accounts behind the buckets',
      paragraphs: [
        'A bucket in an outside account is the account’s: the credentials are set on the project, checked without being kept, and then the bucket is made in the account they open. The one that has not been set is not made — the answer is the one that says so, and which one is missing.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST   /api/v1/projects/:id/storage/credentials/cloudinary     the account, kept encrypted
POST   /api/v1/projects/:id/storage/credentials/cloudinary/test   checked, not kept
POST   /api/v1/projects/:id/storage/credentials/telegram      and the same, for it
PATCH  /api/v1/projects/:id/storage/config                     which provider a bucket is made in, by default`,
        },
      ],
    },
    {
      heading: 'From a terminal',
      code: [
        {
          label: 'The CLI',
          code: `fidscript storage list-buckets -p <project>
fidscript storage create-bucket <name> [--provider internal|cloudinary|telegram]
fidscript storage list-files <bucketName> [--prefix …]
fidscript storage upload <bucketName> <fileKey> <localPath>
fidscript storage delete-bucket <name>`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The address out is the one the API gives',
        body: 'The terminal does the putting in, not the taking out: the signed and the public address are on the API and the SDK, and the file the terminal put in is deleted by the id it came back with, not by the name it went in under.',
      },
    },
    {
      heading: 'What the store also holds',
      paragraphs: [
        'The copies of a database, when a backup is made, are kept in this same store, under their own names, beside yours. The one that takes the store away takes the copies with it, and a restore with no copy is a restore that cannot be done.',
      ],
    },
    {
      heading: 'The app runtime',
      paragraphs: [
        'The registry that holds the built images of your deployments is a different thing, and it is not yours to use. It is the platform’s, and it has no screen of its own — only its health.',
      ],
    },
  ],
};
