import type { DocPage } from './types';

export const credentials: DocPage = {
  slug: 'credentials',
  title: 'Credentials and keys',
  description:
    'The five ways in — the session, the account key, the project key, the registry token, the email key — and which one is which.',
  group: 'Operate',
  blocks: [
    {
      paragraphs: [
        'Five kinds of credential move through the platform, and the trouble usually starts when they are read as one.',
      ],
      code: [
        {
          label: 'The five',
          code: `session        the person, signed in to the dashboard — a JWT pair, rotated and revocable
fsk_…          an account key: “this machine may do what I may do” — your rights, under its scope list
fpk_…          a project key: “this key may do what this project's services need, and nothing else”
registry token npm's own credential for the package registry, minted for you by the platform
ek_…           an email key: speaks only for one project's mail; email:send carries email:read and email:write`,
        },
      ],
      note: {
        kind: 'note',
        title: 'An application’s visitors are not this',
        body: 'The sign-in a published application gives its own users — the magic code, the app’s JWT pairs — is a different identity system entirely. It is not a platform credential, and it is not “login”.',
      },
    },
    {
      heading: 'The account key, fsk_',
      paragraphs: [
        'It resolves to you, and it carries your rights under a scope list — an empty list is the platform’s way of saying “no ceiling”, so a leaked full-scope account key is a leaked account. The plaintext is shown once, then only a hash is kept. A key may revoke itself, which is how a machine goes away.',
      ],
      code: [
        {
          label: 'The API',
          code: `GET    /api/v1/auth/api-keys            the list — never the plaintexts
POST   /api/v1/auth/api-keys            create; { name, permissions?, expiresAt? } — the key is shown once
DELETE /api/v1/auth/api-keys/:id        a session revokes any of the account's; an fsk_ revokes its own

GET /api/v1/auth/scope-catalogue        every scope the platform knows — feeds the picker and the CLI's help`,
        },
      ],
      note: {
        kind: 'warning',
        title: 'Scopes are a ceiling, not a floor',
        body: 'An empty permissions list is full power inside the key’s boundary. Minimum-scope discipline starts the moment you write a list down: a deploy-only key needs deployments:write, and the mint guard stops an account key from handing out a project key wider than its own scope set.',
      },
    },
    {
      heading: 'The project key, fpk_',
      paragraphs: [
        'No person stands behind it. It resolves to the project and its permission list, and the guard compares the key’s project with the route’s project on every call — it may only ever reach its own. It cannot link a registry account, connect GitHub, mint keys wider than itself, or touch another project’s env vars, names and values alike. Only the project’s owner and admin mint and revoke them.',
      ],
      code: [
        {
          label: 'The API',
          code: `GET    /api/v1/projects/:id/api-keys
POST   /api/v1/projects/:id/api-keys       owner or admin; { name, permissions? } — shown once
DELETE /api/v1/projects/:id/api-keys/:keyId   owner or admin

# and the guard chain on every project route:
ApiKeyOrJwtGuard → ScopeGuard → ProjectMemberGuard`,
        },
      ],
      note: {
        kind: 'note',
        title: 'Which key for which machine',
        body: 'Use an fpk_ for webhooks, CI, and server-side code that needs one project’s services — that is the whole point: it cannot reach the rest. Use an fsk_ for a person’s machine, where the work crosses projects.',
      },
    },
    {
      heading: 'Signing in',
      paragraphs: [
        'The dashboard signs in by email and password, by a six-digit code sent to the email, or by a magic link. If two-factor is on, the first half comes back as a challenge — the session is minted only when the code is shown. A machine that cannot open a browser signs in by the device code: the terminal asks for one, the person signs in at the printed address and picks the permissions, and the terminal’s poll receives the key — exactly once; the first poller wins, the row is spent, and the plaintext is wiped.',
      ],
      code: [
        {
          label: 'The flows',
          code: `# the dashboard
POST /api/v1/auth/login | magic-code | verify-magic-code | magic-link/verify
POST /api/v1/auth/mfa/challenge                  the second half, when it is on

# the terminal
POST /api/v1/auth/device-code                   a code, XXXX-XXXX, ten minutes, capped per address
POST /api/v1/auth/device-link                  the person's side: the link, fifteen minutes
GET  /api/v1/auth/device-link/poll              pending · slow_down · success · access_denied · expired
POST /api/v1/auth/device-link/approve           mints the fsk_, named cli-device-link
POST /api/v1/auth/device-link/deny             

# sessions
GET    /api/v1/auth/sessions
DELETE /api/v1/auth/sessions/:id
DELETE /api/v1/auth/sessions/others             every one but this`,
        },
      ],
    },
    {
      heading: 'Two-factor',
      paragraphs: [
        'A TOTP, with a set of recovery codes — shown once, kept as hashes. Enrolling while it is on needs a current code; switching it off needs the password or one. Recovery codes are regenerated as a fresh set, never read back.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/auth/mfa/setup             the secret and the otpauth URL
POST /api/v1/auth/mfa/verify            the first code, and it is on
GET  /api/v1/auth/mfa/status
POST /api/v1/auth/mfa/recovery-codes
POST /api/v1/auth/mfa/disable`,
        },
      ],
    },
    {
      heading: 'The registry link',
      paragraphs: [
        'The package registry keeps its own identity, and linking is the platform minting that account for you: the platform generates the password and keeps it encrypted — it never comes back — and the one that leaves is the npm token, which your machine stores. The token may be re-minted any time from the kept password; unlinking revokes every token minted for the registry user, and if the registry will not revoke, the platform says so instead of claiming the link is broken.',
      ],
      code: [
        {
          label: 'The API and the CLI',
          code: `POST   /api/v1/auth/registry/link     the token, the only secret that leaves
GET    /api/v1/auth/registry          status only
DELETE /api/v1/auth/registry

fidscript registry link | unlink | token rotate | status | whoami
fidscript registry list | versions <pkg> | search <q> | info <pkg>
fidscript registry publish [dir] | unpublish <pkg@version> | remove <pkg>`,
        },
        {
          label: 'Where the token goes',
          code: `~/.fidscript/registry.json            the link, and the token
~/.npmrc                              pointed at the registry for the @fidscript-deploy and @fidscript scopes`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The username is the email, folded',
        body: 'Registry usernames are derived from the email, with the @ folded to a point — and that is not one-to-one. A collision with another account’s does not take the other’s shelf: the link fails, and the two have to arrange it.',
      },
    },
    {
      heading: 'GitHub',
      paragraphs: [
        'A connection is either the OAuth — the dashboard opens the authorise address, the exchange happens on the platform — or a personal token, stored encrypted and never returned. A project key is refused on the token path: there is no person to connect.',
      ],
      code: [
        {
          label: 'The API and the CLI',
          code: `GET  /api/v1/users/me/github/connect       the authorise address
GET  /api/v1/users/me/github/repos        and the branches of one
POST /api/v1/users/me/github/token         the personal-token path — a project key is refused
DELETE /api/v1/users/me/github

fidscript github status | connect [--token <pat>] | disconnect | repos | branches <owner/repo>`,
        },
        {
          label: 'The least a token needs',
          code: `# a repo-scoped OAuth or GitHub App first; otherwise
# a classic personal token:  repo + admin:repo_hook — not org-admin, not delete_repo
# a fine-grained one:  repo-scoped, Contents: read + Web hooks — but it cannot register the webhook
# the platform registers its own webhooks; a fine-grained token cannot do that part`,
        },
      ],
    },
    {
      heading: 'The organisation',
      paragraphs: [
        'An organisation is a named group of users with roles — the built-ins, and custom ones with an explicit permission list — and teams inside it for shared membership. A member row binds a user to a role; inviting makes a token good for seventy-two hours, and the one who holds it accepts through the open path. The one who makes it is in it as owner; only the owner takes it away.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/organizations                the maker goes in as OWNER
POST /api/v1/organizations/:id/roles      a custom one; PATCH / DELETE by ADMIN
GET  /api/v1/organizations/:id/members    and the team members, one role each — LEAD · MEMBER · VIEWER
POST /api/v1/organizations/:id/invitations
POST /api/v1/invitations/accept           open — the token is the proof`,
        },
      ],
    },
  ],
};
