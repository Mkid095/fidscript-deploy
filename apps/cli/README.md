# @fidscript-deploy/cli

The FIDScript command line — the platform and its npm registry, driven from
a terminal.

Published from this repository to the FIDScript registry.

## Install

```bash
npm install --registry=https://registry.fidscript.com -g @fidscript-deploy/cli
```

## Use

```bash
fidscript login
#  1. Add a key         — paste a key minted in the dashboard (Settings → API keys)
#  2. Use website login — sign in in the browser, choose the permission,
#                          and the key lands here
```

`fidscript login` is the way in: a short menu, two paths. The website path
opens a short-lived approval link in your browser — sign in (that is the
credential), choose the permission (all of it, or the specific scopes), and
the terminal receives its revocable key the moment the approval lands. On a
machine with no credentials at all, that is the whole of the setup.

Store a raw key straight away, skipping the menu:

```bash
fidscript login <fsk_…>
```

```bash
fidscript projects list
fidscript deployments list
fidscript functions logs my-function
```

Every command takes `-o json` when a script is reading it.

## The registry

The CLI is the client for the FIDScript npm registry. It talks to the
registry directly over HTTP — it does not go through the MCP server.

```bash
fidscript registry login --token <your token>
fidscript registry whoami
fidscript registry list
fidscript registry versions @fidscript-deploy/sdk
fidscript registry search "@fidscript-deploy"
fidscript registry info @fidscript-deploy/cli
fidscript registry publish --tag latest
fidscript registry unpublish @fidscript-deploy/cli@1.1.3
fidscript registry guide npm
```

The token is read from `FIDScript_REGISTRY_TOKEN`, then `NPM_TOKEN`, then
`~/.fidscript/registry.json`, then the npm token in `~/.npmrc`. It is never
written into a project.
