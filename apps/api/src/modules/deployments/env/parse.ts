/**
 * The file parsers the discovery reads through.
 *
 * All of them are pure functions over text, and all of them extract
 * **names only** — an example file may hold placeholders or real values,
 * and neither belongs in a report or a log. What a parser records is which
 * variables a file mentions, whether a value sits next to the name, and
 * what annotations the operator wrote in the file.
 */

/**
 * The variable names the platform accepts in an environment.
 *
 * The same rule the console's editor uses: letters, digits, and _ . -,
 * starting with a letter, digit, or _. A `.env.example` may name things
 * loosely, and an operator who typed `my_db_url` should be offered it,
 * not dropped.
 */
export const ENV_KEY_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** The env example files a repository keeps for its operators. */
export const ENV_EXAMPLE_FILES = [
  '.env.example',
  '.env.sample',
  '.env.template',
];

/** The compose files a repository may carry. */
export const COMPOSE_FILE_NAMES = [
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
];

/** One variable line as an env-file parser found it. */
export interface ParsedEnvEntry {
  key: string;
  /** Whether a value sits next to the name in the file (an empty value is no value). */
  hasValue: boolean;
  /** The annotation the operator wrote: `# @required` / `# @optional`. */
  annotation?: 'required' | 'optional';
}

/** The annotation comment forms the platform understands. */
const ANNOTATION_RE = /^\s*#\s*@?\s*(required|optional)\s*$/i;

/**
 * The variables a dotenv-style file asks for.
 *
 * `export FOO=bar`, `FOO="bar"`, and `FOO=` are all the same thing with
 * different amounts of ceremony; a bare `# @required` comment claims the
 * next variable, and a trailing `# @required` claims the variable on its
 * own line. Everything else in the file — `export`, quotes, blanks, other
 * comments — is ceremony, not data.
 */
export function parseEnvFileText(text: string): ParsedEnvEntry[] {
  const entries: ParsedEnvEntry[] = [];
  let pendingAnnotation: 'required' | 'optional' | undefined;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    // A whole-line comment may be an annotation claiming the next variable.
    if (line.startsWith('#')) {
      const annotation = ANNOTATION_RE.exec(line)?.[1]?.toLowerCase() as
        | 'required'
        | 'optional'
        | undefined;
      pendingAnnotation = annotation ?? undefined;
      continue;
    }

    const eq = line.indexOf('=');
    if (eq <= 0) {
      // Not an assignment. Not a variable line; it does not consume a
      // pending annotation either — the annotation claims the next
      // variable, whatever comes between.
      continue;
    }

    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    if (!ENV_KEY_RE.test(key)) {
      pendingAnnotation = undefined;
      continue;
    }

    let value = line.slice(eq + 1).trim();
    // An annotation may ride at the end of the line: `KEY= # @optional`.
    const inlineAnnotation = ANNOTATION_RE.exec(
      value.replace(/^.*#/, '#'),
    )?.[1]?.toLowerCase() as 'required' | 'optional' | undefined;

    // Unquote a quoted value; the content is not used, only whether it
    // is empty. `KEY=""` is an empty value — the operator left it to be
    // filled in.
    if (
      value.length >= 2 &&
      ((value[0] === '"' && value.endsWith('"')) ||
        (value[0] === "'" && value.endsWith("'")))
    ) {
      value = value.slice(1, -1).trim();
    }

    entries.push({
      key,
      hasValue: value.length > 0,
      annotation: inlineAnnotation ?? pendingAnnotation,
    });
    pendingAnnotation = undefined;
  }
  return entries;
}

/** One Dockerfile build-time declaration. */
export interface DockerfileEnvEntry {
  key: string;
  /** Whether the declaration carries a default. */
  hasDefault: boolean;
  /** The default itself — a hint, never a secret in practice. */
  default?: string;
  /** `ARG` (build time) or `ENV` (baked into the image). */
  kind: 'ARG' | 'ENV';
}

/**
 * The build-time variables a Dockerfile declares.
 *
 * `ARG` and `ENV` are **hints**: the file tells the platform what the
 * image knows about, so an operator is offered the names — but a
 * declaration in a Dockerfile is not a requirement the platform enforces,
 * the build already encodes whatever defaults it needs.
 */
export function parseDockerfileEnv(text: string): DockerfileEnvEntry[] {
  const out: DockerfileEnvEntry[] = [];

  // Line continuations: a `\` at end of line belongs to one statement.
  const statements = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+\\+$/, ''))
    .join('\n')
    .split('\n');

  for (const raw of statements) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;

    const arg = /^\s*ARG\s+(.+)$/.exec(line);
    if (arg) {
      // `ARG A B C=1 D="x"` — several names on one line is legal.
      for (const token of arg[1].trim().split(/\s+/)) {
        const eq = token.indexOf('=');
        const name = eq > 0 ? token.slice(0, eq) : token;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
        out.push({
          key: name,
          hasDefault: eq > 0,
          default: eq > 0 ? token.slice(eq + 1).replace(/^["']|["']$/g, '') : undefined,
          kind: 'ARG',
        });
      }
      continue;
    }

    const env = /^\s*ENV\s+(.+)$/.exec(line);
    if (env) {
      const body = env[1].trim();
      // Two forms: `ENV NAME VALUE …` and `ENV NAME=V VALUE2=V2 …`
      if (body.includes('=')) {
        for (const token of body.split(/\s+(?=[A-Za-z_][A-Za-z0-9_]*=)/)) {
          const eq = token.indexOf('=');
          if (eq <= 0) continue;
          const name = token.slice(0, eq).trim();
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
          out.push({
            key: name,
            hasDefault: true,
            default: token.slice(eq + 1).replace(/^["']|["']$/g, ''),
            kind: 'ENV',
          });
        }
      } else {
        // `ENV NAME VALUE` — one name, the rest of the line its value.
        const space = body.indexOf(' ');
        const name = space > 0 ? body.slice(0, space) : body;
        if (name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
          out.push({
            key: name,
            hasDefault: space > 0,
            default: space > 0 ? body.slice(space + 1).trim() : undefined,
            kind: 'ENV',
          });
        }
      }
    }
  }
  return out;
}

/** What a compose file asks of the host, and what it injects into the container. */
export interface ComposeEnvScan {
  /**
   * `${VAR}` / `${VAR:-def}` interpolations — host-side. They are read when
   * the compose file itself is rendered, before any container exists:
   * build-time, from the machine's environment, not the container's.
   */
  interpolation: Map<string, { hasDefault: boolean }>;
  /** Variables injected into the container — runtime. */
  containerEnv: Set<string>;
  /** `env_file:` names the compose file pulls in. */
  envFiles: string[];
  /**
   * Container `environment:` keys with **no** value: those mean "take it
   * from the host", so they are requirements on the outside, not
   * declarations inside.
   */
  hostPassThrough: Set<string>;
}

/**
 * The compose file's environment variables, in their two meanings.
 *
 * Interpolation (`${VAR}` in any value) and the container's `environment`
 * / `env_file` entries are **different things** — one is read while the
 * file is rendered on the host, the other is set inside a running
 * container — and the discovery keeps them apart: an interpolation
 * variable is a build-time requirement, a container variable a runtime
 * one, and neither is reported under the other's stage.
 *
 * The scan is deliberately conservative: it reads names out of a YAML
 * file without a YAML dependency, so it would rather miss an unusual
 * layout than invent one.
 */
export function scanComposeFile(text: string): ComposeEnvScan {
  const interpolation = new Map<string, { hasDefault: boolean }>();
  for (const match of text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(:([-+?])([^}]*))?\}/g)) {
    const name = match[1];
    // `${VAR:?err}` errors when unset: no default.
    // `${VAR:-def}` and `${VAR:+alt}` carry a value: a default.
    const operator = match[3];
    const hasDefault = operator === '-' || operator === '+';
    if (!interpolation.has(name)) interpolation.set(name, { hasDefault });
  }

  const containerEnv = new Set<string>();
  const hostPassThrough = new Set<string>();
  const envFiles: string[] = [];

  const lines = text.split(/\r?\n/);
  let inEnvironment = false;
  let environmentIndent = -1;

  for (const raw of lines) {
    const trimmed = raw.trim();
    const indent = trimmed.length ? raw.length - raw.trimStart().length : 0;

    if (!inEnvironment) {
      if (/^environment\s*:\s*(#.*)?$/.test(trimmed)) {
        inEnvironment = true;
        environmentIndent = indent;
        continue;
      }
      if (/^env_file\s*:/i.test(trimmed)) {
        // `env_file: name` or a block list under `env_file:`
        const inline = trimmed.replace(/^env_file\s*:/i, '').trim();
        if (inline) envFiles.push(inline.replace(/^["']|["']$/g, ''));
        else envFiles.push(...collectListItems(lines, lines.indexOf(raw), indent));
      }
      continue;
    }

    // The block runs while the file stays indented under it; a list item
    // may legally sit at the key's own indent. Anything else is a new key.
    const itemAtBlockLevel =
      trimmed.startsWith('-') && indent === environmentIndent;
    if (!trimmed || (indent <= environmentIndent && !itemAtBlockLevel)) {
      inEnvironment = false;
      // This line is outside the block — look at it for its own keys.
      if (/^env_file\s*:/i.test(trimmed)) {
        const inline = trimmed.replace(/^env_file\s*:/i, '').trim();
        if (inline) envFiles.push(inline.replace(/^["']|["']$/g, ''));
        else envFiles.push(...collectListItems(lines, lines.indexOf(raw), indent));
      }
      continue;
    }

    if (trimmed.startsWith('-')) {
      const item = trimmed.slice(1).trim();
      if (!item || item.startsWith('#')) continue;
      const eq = item.indexOf('=');
      const colon = item.indexOf(':');
      const key =
        eq > 0
          ? item.slice(0, eq).trim()
          : colon > 0 && (eq < 0 || colon < eq)
            ? item.slice(0, colon).trim()
            : item;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      containerEnv.add(key);
      // `- KEY` with no value is a pass-through from the host.
      if (eq < 0 && colon < 0) hostPassThrough.add(key);
    } else if (/^[A-Za-z_][A-Za-z0-9_]*\s*:/.test(trimmed)) {
      // Mapping form: `KEY: value` or bare `KEY:` (pass-through).
      const colon = trimmed.indexOf(':');
      const key = trimmed.slice(0, colon).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      containerEnv.add(key);
      if (trimmed.slice(colon + 1).trim() === '') hostPassThrough.add(key);
    }
  }

  return { interpolation, containerEnv, envFiles, hostPassThrough };
}

/** The items of a block-list under `key:` at the given line, if the file uses one. */
function collectListItems(lines: string[], atLine: number, indent: number): string[] {
  const out: string[] = [];
  for (let i = atLine + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const itemIndent = lines[i].length - lines[i].trimStart().length;
    if (!line.startsWith('-') || itemIndent <= indent) break;
    out.push(line.replace(/^-\s*/, '').replace(/^["']|["']$/g, ''));
  }
  return out;
}
