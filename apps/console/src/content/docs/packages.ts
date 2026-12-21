import type { DocPage } from './types';

export const packages: DocPage = {
  slug: 'packages',
  title: 'Packages',
  description: 'The project’s registry: accounts, packages, and how they stay in step.',
  group: 'Platform',
  blocks: [
    {
      paragraphs: [
        'The registry is the platform’s own: one npm registry for the whole platform, a home for the artifacts your team makes. What is published to it is not on the public registry — and what the public registry holds passes through it, so installs never need a second source.',
        'A package is published from a machine, not from the console. The console’s job is everything around the publish: the account that signs in, the address it talks to, which packages belong to which project, and the configuration that makes a machine — or an agent — do it without ever holding a secret in a file.',
      ],
    },
    {
      heading: 'The project’s registry screen',
      paragraphs: [
        'Every project has its own view of the registry — the Packages screen, under the project. It shows, at a glance: the accounts connected to the project, the packages this project chose to use, the updates that are waiting, and the notices that are not yet read.',
        'A connection is a fact with a date, not a badge. The screen only says “verified” after the registry itself accepted the credential, and it says “registry unreachable” when the registry did not answer — those are different things, and the screen keeps them apart.',
      ],
    },
    {
      heading: 'Connecting an account',
      paragraphs: [
        'There are two ways a registry account reaches a project.',
      ],
      list: [
        'Generate one for the project. The platform creates the registry account under its username, keeps its password encrypted, and hands you a token once. Disconnecting a generated account that no other project uses removes it from the registry; every token minted for it stops working.',
        'Connect an existing one. You give the username and the password — the name is what signs in; an email, when you add one, is only where update notices go. The platform checks the sign-in against the registry, and only an accepted one connects. A rejected password is reported as rejected — the connection is not reported successful because a credential was submitted.',
      ],
      note: {
        kind: 'note',
        title: 'Connecting an account assigns nothing',
        body: 'An account with twenty packages connected to a project does not make any of them the project’s. The packages a project uses are chosen, one by one, on the screen — and those choices are the project’s alone. Removing a package from a project removes the choice; the package stays published, for everyone else.',
      },
    },
    {
      heading: 'Choosing packages',
      paragraphs: [
        'The catalogue is what the registry holds: name, version, description, and — for the ones this project chose — what version the builds carry and whether a newer one exists.',
        'Choosing a package is what makes it the project’s. It does not install anything into a running app: the choice is merged into the build, and the next deployment is the moment the running application carries it.',
      ],
    },
    {
      heading: 'The token',
      paragraphs: [
        'Connecting an account returns the registry token once. It is the credential a machine uses to install from and publish to the registry.',
        'The token is read from the environment — FIDSCRIPT_REGISTRY_TOKEN, or NPM_TOKEN where the build reads it — so a CI job publishes without ever holding it in a file. The configuration the screen generates references the variable, never the value: the .npmrc it prints can be committed, because the secret is not in it.',
      ],
      note: {
        kind: 'warning',
        title: 'A token in a repository is a published token',
        body: 'The token belongs in the environment of the machine that uses it. It never goes in the repository, in a lockfile, in an agent’s instruction file, or in this documentation.',
      },
    },
    {
      heading: 'Installing in a deployment',
      paragraphs: [
        'A deployment that depends on a private package installs through the registry with its own credential: the token is a variable on the project, and the build reads it from there. It never touches the repository, and it is not in the image that is built.',
      ],
      list: [
        'In the project: add FIDSCRIPT_REGISTRY_TOKEN with the registry token.',
        'Assign the package on the project’s Packages screen.',
        'The next deployment installs through the platform registry, with it.',
      ],
      note: {
        kind: 'note',
        title: 'A scope can be open to anonymous reads',
        body: 'The registry’s owner opens a scope on the platform’s Applications screen. An open scope needs no token at all: the repository carries a .npmrc with the scope’s address only, and the build installs from it. Publishing stays closed either way — the rule decides who reads, not who writes.',
      },
    },
    {
      heading: 'Publishing',
      list: [
        'Sign in to the registry — npm login --registry <address>.',
        'Point the scope at it, in the package’s own .npmrc.',
        'Publish it — npm publish.',
      ],
      code: [
        {
          label: 'The walkthrough',
          code: `npm login --registry https://registry.fidscript.com
npm config set @fidscript-deploy:registry https://registry.fidscript.com
npm publish`,
        },
      ],
      paragraphs: [
        'A published version is immutable: publishing version 1.2.0 twice is refused the second time. A new version is a new number.',
        'The CLI publishes too — fidscript registry publish — with the token from the environment, the same way.',
      ],
    },
    {
      heading: 'Keeping packages in step',
      paragraphs: [
        'An assigned package does not need a redeploy-and-edit: when a chosen package moves in the registry, the platform’s sync pass reads it, and the next build the project starts carries the version the project now points at. The repository is never touched, and the lockfile follows the manifest inside the build.',
        'What moves, and when, is the project’s policy, per connection:',
      ],
      list: [
        'Manual — updates are detected and shown; nothing moves until a person says so.',
        'Notify — updates are detected, the notice lands on the project’s Packages screen and is emailed to the connection’s recipient; a person approves, and the approved version ships with the next deployment they start.',
        'Auto compatible — patch and minor moves apply on their own, the same way; a major move still waits for the person. The policy is an opt-in; the default is notify.',
      ],
      note: {
        kind: 'note',
        title: 'An update never deploys by itself',
        body: 'Nothing in the sync moves a running application. The new version becomes what the project carries when the next deployment starts — the ordinary one, the one the person would have started anyway.',
      },
    },
    {
      heading: 'When the registry offers something new',
      paragraphs: [
        'The platform watches the registry on a schedule — a new package under a connected account, a new version of one the project uses — and asks the project’s Packages screen about it, there and nowhere else. The answers are remembered, per project: “add it” makes it the project’s; “not for this project” is closed; “ignore” stops the questions for that package, for that project only, and the ignore can be taken back from the same screen. A dismissed or ignored package is never asked about again, and deleting one of these answers never touches the registry.',
      ],
    },
    {
      heading: 'For an AI coding agent',
      paragraphs: [
        'The project’s Packages screen generates an instruction block for an agent: which registry, which packages are this project’s, how to install, and the rules — the token comes from the environment, it is never committed, and nothing private is installed or published without the owner’s say-so.',
        'The block contains no credential. It names the variable the credential lives in; the value is the machine’s business.',
      ],
    },
  ],
};
