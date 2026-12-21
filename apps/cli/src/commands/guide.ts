/**
 * CLI command — fidscript guide.
 *
 * The complete, human-readable guide: how the credential model works, what
 * every command group does, and how to go from a fresh machine to a running
 * deployment. `fidscript --help` points here; this is the "read me" that
 * actually lives next to the tool.
 */
import { Command } from 'commander';

const GUIDE = `
FIDSCRIPT CLI — OPERATOR GUIDE
=============================

GETTING STARTED (a fresh machine)
  # npm does not know the registry yet, so the first install names it:
  npm install -g @fidscript-deploy/cli --registry=https://registry.fidscript.com
  fidscript configure           # where is the platform + which project is "current"
  fidscript login               # email + password → a revocable token, and the
                                # registry account links to the same login — npm
                                # itself gets pointed at the registry (~/.npmrc)
  fidscript whoami              # who am I, and what can I see
  fidscript update              # check the platform registry for a newer CLI
                                # and upgrade the global install in place
                                # (--check to only report)

HOW CREDENTIALS WORK
  One login reaches everything:
   - \`fidscript login\` proves the password (and MFA, when enrolled), then mints
     a single revocable *account* token. That token acts as you — it can manage
     projects, deploy, publish, and reach WhatsApp/Instant. Project-scoped
     access is still enforced by the platform, not trusted here.
   - The registry (npm) account is linked by the same login, so you do not keep
     a second set of credentials. \`fidscript registry link\` mints (or re-mints)
     the registry token; \`fidscript registry unlink\` breaks the tie and
     revokes the tokens issued under it. The two credentials stay independent:
     revoking the platform token never touches the registry token, and
     unlinking the registry never touches the platform token.
   - Tokens are created, listed, and revoked from the dashboard; the CLI stores
     and uses one. \`fidscript login <key>\` stores a token the dashboard made.

MANAGING A PROJECT
  fidscript projects list | create <name> | get <id>
  fidscript deployments list | get <id> | logs <id>
  fidscript deployments deploy [--branch main] [--ref <sha>] [--watch]
                                  # manual trigger (CI shape): build from a
                                  # ref or an exact commit, stream the log
  fidscript deployments create | stop <id> | restart <id> | rollback <id> | destroy <id> | build-config
  fidscript deployments deliveries   # the webhook record: what the edge saw,
                                  # and whether a dropped push built or not

GITHUB + PUSH-TO-DEPLOY (no manual deploy needed)
  fidscript github status             # is a GitHub account connected to this login?
  fidscript github connect            # store a PAT (repo scope) — or the dashboard's
                                  # OAuth popup at Settings → Integrations
  fidscript github repos | branches <owner/repo>
  fidscript deployments deploy --watch    # the first deploy from a github.com repo
                                  # auto-registers the push webhook
  fidscript deployments git-status  # the pipeline in one read: connected? webhook
                                  # registered? auto-deploy on? which commit is live?
  fidscript deployments auto-deploy on|off   # the gate: on = every push to the branch
                                  # builds and ships — commit + push is all that is needed
  fidscript deployments reconnect-webhook    # repair when GitHub lost the hook
  - auto-deploy is ON by default: link GitHub, deploy once, then every push to the
    branch deploys by itself. Check the result with \`deployments git-status\` and
    \`deployments deliveries\`.
  fidscript functions list | create <n> | get <id> | invoke <id> | logs <id>
  fidscript functions deploy <n> --file handler.ts   # or --dir <dir> [--entry f] [--minify]
  fidscript functions public <n> [--cors a.com,b.com]  # or --off: a stable public URL
  fidscript databases list | create <n> | get <id> | delete <id>
  fidscript storage list-buckets | upload <b> <k> <path> | delete-bucket <n>
  fidscript queues list | create <n> | publish <id> <msg> | purge <id>
  fidscript cron list | create <n> <schedule> | trigger <id> | delete <id>
  fidscript domains list | create <d> | get-dns-records <id> | check-health <id>
  fidscript domains dns plan <d> | auto-configure <d> | apply <changeSet> |
        rollback <changeSet> | propagation <d>   # the "set up the DNS" verbs
  fidscript env list | pull | push
  fidscript email send -t <to> -s <subj> [--attach file.pdf --attach logo.png:logo] | inbox | status <id> | templates
                                  # --attach repeats; the :contentId marks it inline
  fidscript email mailbox list | create <part> --domain <d> --password <pw> | delete <id>
  fidscript email alias list | create <part> --domain <d> --to-mailbox <id>|--to <a>|--webhook <u>
  fidscript email egress-health -p <id>   # is the platform's outbound SMTP credential
                                          # actually authenticating right now? (535 = the queue is dead)
  fidscript email retry-dead -p <id> [-y] # re-enqueue the project's DEAD outbound messages
                                          # so they deliver once the egress credential is fixed

THE CREDENTIALS THE PROJECT WORKS ON
  fidscript keys scopes                  # every grantable permission, grouped, with
                                          # what each reaches — read this before you mint
  fidscript keys list | create <name> [--perm <scope>] | revoke <keyId>
                                          # create shows the key value exactly once

FUNCTIONS — THE RUNTIME, THE CONTRACT, THE LIMITS
  Runtimes: node (Node 20, image node:20-alpine) and python (Python 3.11).
    Deno is NOT a runtime here — a Deno edge function ports to Node. The
    supported runtimes and their versions are the ones above, and only those.
  Handler: the file exports \`handler\`, called as \`handler(event)\`.
    - via the public URL, \`event\` is { body, authorization, headers,
      content-type } (+ bodyBase64 for binary/multipart bodies).
    - via \`functions invoke\`, \`event\` is the payload you passed.
    Web APIs (fetch, Response, FormData, web crypto) and Buffer are available.
  Return: a value → 200 + JSON body. A web \`Response\`, or
    { statusCode, headers, body }, → that status + headers go back. A thrown
    error → a 5xx with the message. Set your own status/headers this way.
  Email side-effect: return { …, email: { to, subject, text | html,
    from? | fromAliasId?, replyTo? } } and the platform sends it IN-PROCESS
    (no sandbox network, no self-call). You get emailResult back in your
    JSON body + x-fidscript-email-message-id / -status headers; messageId is
    the same id the email webhooks report on bounced/delivered.
  Limits (defaults, all publishable): memory 256 MB per call (max 1024),
    timeout 30 s (max 300), code up to 10 MB, request body up to 10 MB,
    response up to 10 MB. A call that outgrows its timeout is a 504, not a hang.
    \`functions create -r node --memory 512 --timeout 300\` raises them.
    Network: a call is isolated by default (no outbound). The host operator
    can enable egress (FUNCTIONS_SANDBOX_NETWORK), which lets a function
    fetch its own backends; every other cap above still applies.

READING THE MACHINE
  fidscript observability requests | failures | logs | containers   # per-project
  fidscript monitoring metrics <name> | alerts list | rules list | channels test <id>
  fidscript system containers -p <id>      # the containers a project is running
  fidscript system space                   # where the disk goes: root fs + Docker,
                                           # what is honestly reclaimable
  fidscript system reclaim [--deep] [-y]   # safe (default) or deep — never touches
                                           # volumes or running containers

THE BACKEND + CHANNELS
  fidscript instant status | health | provision | config | delete  # the data plane
  fidscript instant credentials            # the app admin token, shown once
                                  # (owner/admin) — the CLI + bulk import run on it
  fidscript instant rotate-token [--grace <min>]     # replace it; the old one keeps
                                  # answering on this platform for the grace window
  fidscript instant export-schema [-o f]   # schema + attrs + permission rules, for a
                                  # far side to recreate the app from
  fidscript instant import <rows.jsonl> [--batch 200] [--pause 500] [--from-line N]
                                  # bulk import, resumable: a stopped run writes
                                  # <file>.resume with the exact next command
  fidscript instant count <entity>         # the target number an import is checked against
  fidscript instant handoff                                   # where schema/InstaQL work lives
  fidscript whatsapp state | connect | identity | disconnect  # the WhatsApp connection
  fidscript whatsapp handoff                                  # where messaging work lives

WHEN A TASK BELONGS TO A SIBLING TOOL
  - InstantDB data-model work (schema, InstaQL, app users)  → the \`instantself\` CLI
  - WhatsApp messaging (sessions, sending, contacts)         → the \`viventure\` CLI
  \`fidscript instant handoff\` / \`fidscript whatsapp handoff\` print the tool's
  summary and — when it is not installed — the install command.

THE PLATFORM'S APPLICATIONS
  fidscript applications list | install <id> | status [id]   # install + watch the apps

PUBLISHING TO THE REGISTRY
  fidscript registry link                 # link the account AND point npm at the
                                          # registry: ~/.npmrc gets the scope routing
                                          # (@fidscript-deploy, @fidscript) + the token
  fidscript registry whoami | list | search <q> | browse | info <pkg>
  fidscript registry publish [dir] [--tag latest]   # publishes to registry.fidscript.com
  fidscript registry token rotate   # re-mint the token without a full re-link
  fidscript registry unlink               # revokes the tokens, clears the local copy,
                                          # and drops the token line from ~/.npmrc
  fidscript registry guide [tool]         # per-tool install/publish recipes

FOR AN AI AGENT
  fidscript skill install [--agent claude|cursor]   # the operator skill + MCP companion
  fidscript skill remove

OUTPUT + PROJECT TARGETING
  -o table|json|raw on any read command; -p <project> to target one (default: current).

WHEN SOMETHING FAILS
  - "No API URL configured"   → fidscript configure
  - "Not logged in"           → fidscript login
  - "Missing scope"           → the token is narrower than the action; make a broader
                                one in the dashboard, then fidscript login <key>
  - a stopped deployment is not an error; \`deployments get\` shows its real state

The dashboard (Settings → Integrations) is where tokens are created, scoped,
and revoked, where the registry link is shown, and where the MCP server's
setup — install line, client configuration and the key it runs on — lives.
The CLI is the same platform, from the terminal.
`.trim();

export function addGuideCommand(program: Command): void {
  program
    .command('guide')
    .description('Print the complete operator guide (what --help points to)')
    .action(() => {
      console.log(GUIDE);
    });
}
