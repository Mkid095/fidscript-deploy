/**
 * The handoff guides — when a task belongs to a sibling tool, point the
 * operator at it, and give them the install command when it is missing.
 *
 * The FIDScript CLI owns the *control plane* (where an app runs, who
 * operates it, and the machine's records). Two other tools own the rest,
 * and this is the one place that names them:
 *
 * - **InstantDB** (the data plane: schema, InstaQL, app users, realtime)
 *   lives in the **instantself** CLI — the `@fidscript/instant-cli` package.
 * - **WhatsApp** (the messaging stack) lives in the **vivenure** CLI —
 *   the `@viventure/cli` package.
 *
 * The install commands are held as constants so the registry names can be
 * corrected in one line if the packages move.
 */
import { existsSync } from 'node:fs';

// ── Install commands (the registry the sibling tools are published on) ──
const INSTANTSELF_PACKAGE = '@fidscript/instant-cli';
const VIVENURE_PACKAGE = '@viventure/cli';
const REGISTRY = 'https://registry.fidscript.com';

export interface HandoffGuide {
  /** The external CLI's binary name, as it appears on PATH. */
  binary: string;
  /** The package that ships it. */
  package: string;
  /** What it owns, in one line. */
  summary: string;
  /** The install command, for when the binary is missing. */
  installCmd: string;
  /** The first commands that get a person working. */
  usageSteps: string[];
}

const HANDOFFS: HandoffGuide[] = [
  {
    binary: 'instantself',
    package: INSTANTSELF_PACKAGE,
    summary:
      'The InstantDB data plane — schema-as-code, InstaQL queries, app users and permissions, and realtime. The platform CLI only manages the connection (status/provision); the data-model work lives here.',
    installCmd: `npm i -g ${INSTANTSELF_PACKAGE} --registry ${REGISTRY}`,
    usageSteps: [
      'instantself --help',
      `instantself auth login   # against ${REGISTRY}'s data plane`,
      'instantself push        # push the local schema',
      'instantself pull        # pull the live schema as code',
    ],
  },
  {
    binary: 'viventure',
    package: VIVENURE_PACKAGE,
    summary:
      'The WhatsApp stack — sessions, messaging, and contact operations. The platform CLI only manages the connection (connect/identity/disconnect); the messaging work lives here.',
    installCmd: `npm i -g ${VIVENURE_PACKAGE} --registry ${REGISTRY}`,
    usageSteps: [
      'viventure --help',
      'viventure status        # the running WhatsApp instance',
      'viventure send …        # send a message',
    ],
  },
];

/** All the handoff guides, or one by tool name. The lookup is tolerant of
 * the operator's spelling: "vivenure" (the way the product is named in
 * writing) and "viventure" (the binary the package actually ships) resolve
 * to the same guide. */
export function findHandoff(tool?: string): HandoffGuide[] | HandoffGuide {
  if (!tool) return HANDOFFS;
  const name = tool.toLowerCase();
  const guide = HANDOFFS.find(
    (g) =>
      g.binary === name ||
      (g.binary === 'viventure' && name === 'vivenure') ||
      (g.binary === 'instantself' && name === 'instant'),
  );
  return guide ?? [];
}

/**
 * Print the handoff for one tool: what to use, and — when that binary is
 * not on this machine — the install command. The PATH check is the
 * operator's machine, not the platform's, so it is a plain file scan.
 */
export function printHandoff(guide: HandoffGuide): void {
  console.log('');
  console.log(`  → ${guide.binary} owns this: ${guide.summary}`);
  if (isOnPath(guide.binary)) {
    console.log(`  Installed. Start with: ${guide.usageSteps[0]}`);
  } else {
    console.log(`  Not installed yet. Install it, then start with "${guide.usageSteps[0]}":`);
    console.log(`    ${guide.installCmd}`);
  }
}

/**
 * Whether an external CLI's binary is available on this machine's PATH.
 * A plain file check over the PATH directories — no `which` dependency,
 * so it behaves the same on a VPS as on a laptop.
 */
export function isOnPath(binary: string): boolean {
  const pathVar = process.env.PATH ?? '';
  const dirs = pathVar.split(':').filter(Boolean);
  for (const dir of dirs) {
    if (existsSync(dir + '/' + binary)) return true;
  }
  return false;
}
