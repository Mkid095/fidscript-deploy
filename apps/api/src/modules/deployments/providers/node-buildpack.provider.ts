/**
 * NodeBuildpackProvider — builds Node.js / frontend apps without a Dockerfile.
 *
 * This is the Vercel/Railway-style auto-detection build provider. Given a
 * cloned repo, it inspects config files and package.json to determine the
 * framework, then generates a tailored multi-stage Dockerfile and runs
 * `docker build`.
 *
 * Detection priority:
 *  1. next.config.*        → Next.js
 *  2. nuxt.config.*        → Nuxt
 *  3. astro.config.*       → Astro
 *  4. svelte.config.*      → SvelteKit
 *  5. vite.config.*        → Vite (covers React, Vue, Svelte, etc.)
 *  6. package.json scripts → Node.js custom
 *  7. index.html           → Static HTML
 *  8. unknown
 *
 * The public `detectFramework()` + `toBuildPlan()` methods are also used by
 * the POST /deployments/detect endpoint to show users what was detected
 * before they commit to deploying.
 */
import { Injectable, Logger } from '@nestjs/common';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';
import {
  BuildProvider,
  BuildContext,
  BuildResult,
} from './build-provider.interface';
import { ShellRunnerService } from '../runner/shell-runner.service';

export type DetectedFramework =
  | 'next'
  | 'nuxt'
  | 'astro'
  | 'sveltekit'
  | 'vite'
  | 'node'
  | 'django'
  | 'flask'
  | 'fastapi'
  | 'python'
  | 'static'
  | 'unknown';

/**
 * BuildPlan — the detection result exposed to the API/dashboard.
 * Returned by POST /deployments/detect and used to render the
 * "Detected: Next.js 15.2.0 / Build: npm run build" UI.
 */
export interface BuildPlan {
  framework: string;
  frameworkLabel: string;
  frameworkVersion?: string;
  buildCommand: string;
  /** The dependency install for the Python family. */
  installCommand?: string;
  startCommand: string;
  outputDirectory: string;
  port: number;
  runtime: string;
  monorepo?: string;
  /** The monorepo app this plan is for, when the root itself is not one. */
  buildTarget?: string;
  /** The applications a monorepo holds, when it holds more than one. */
  apps?: Array<{
    path: string;
    name: string;
    framework: string;
    frameworkLabel: string;
  }>;
  detectedAt: string;
}

interface FrameworkInfo {
  framework: DetectedFramework;
  buildCommand?: string;
  /** The dependency install the repository asks for (Python builders). */
  installCommand?: string;
  startCommand: string;
  port: number;
  outputDir: string;
  /** Monorepo tool detected (pnpm workspaces, turborepo, nx) */
  monorepo?: string;
  /** Version extracted from package.json deps (e.g. "15.2.0") */
  version?: string;
}

/**
 * What the generated Dockerfile knows about the build context — the files
 * the provider itself put there, so the right stages copy them in (the
 * .npmrc the install resolves through) and drop them again (the same file,
 * once the build no longer needs it).
 */
interface DockerfileContext {
  /** A .npmrc is in the build context — either the provider's or the repository's. */
  npmrcInContext?: boolean;
  /** The provider generated the .npmrc (it holds a token) — it must not ship in the image. */
  npmrcWritten?: boolean;
  /**
   * The build-stage env secret is mounted: the generated build RUN must
   * source it (set -a … set +a) so a bundler sees the variables and can
   * inline them (C1 — the build-time pool).
   */
  buildEnvSecret?: boolean;
}

// Map framework IDs to human-readable labels + package names for version lookup
const FRAMEWORK_META: Record<string, { label: string; pkg: string }> = {
  next: { label: 'Next.js', pkg: 'next' },
  nuxt: { label: 'Nuxt', pkg: 'nuxt' },
  astro: { label: 'Astro', pkg: 'astro' },
  sveltekit: { label: 'SvelteKit', pkg: '@sveltejs/kit' },
  vite: { label: 'Vite', pkg: 'vite' },
  node: { label: 'Node.js', pkg: '' },
  static: { label: 'Static', pkg: '' },
  django: { label: 'Django', pkg: 'django' },
  flask: { label: 'Flask', pkg: 'flask' },
  fastapi: { label: 'FastAPI', pkg: 'fastapi' },
  python: { label: 'Python', pkg: '' },
  unknown: { label: 'Unknown', pkg: '' },
};

@Injectable()
export class NodeBuildpackProvider implements BuildProvider {
  constructor(private shell: ShellRunnerService) {}

  name = 'node-buildpack';
  private readonly logger = new Logger(NodeBuildpackProvider.name);

  // The workspace lifecycle (prepare / fetch source / cleanup) is owned by
  // BuildRunnerService. This provider only reads from `context.workspace`.

  // ─── Public: pre-deploy detection ─────────────────────────────────────────

  /**
   * Detect the framework from a workspace path and return a BuildPlan.
   * Used by POST /deployments/detect to show the user what was detected.
   */
  async detectFramework(ws: string): Promise<FrameworkInfo> {
    return this.detect(ws);
  }

  /**
   * The framework id the environment layer classifies with — the same
   * detection, stripped to the id; 'unknown' means "the adapters stay
   * generic, the operator's manifest stands on its own".
   */
  async detectFrameworkId(ws: string): Promise<string | undefined> {
    const info = await this.detect(ws);
    return info.framework === 'unknown' ? undefined : info.framework;
  }

  /** Convert a FrameworkInfo into the API-facing BuildPlan shape. */
  toBuildPlan(info: FrameworkInfo): BuildPlan {
    const meta = FRAMEWORK_META[info.framework] ?? FRAMEWORK_META.unknown;
    return {
      framework: info.framework,
      frameworkLabel: meta.label,
      frameworkVersion: info.version,
      buildCommand: info.buildCommand || 'npm run build',
      installCommand: info.installCommand,
      startCommand: info.startCommand,
      outputDirectory: info.outputDir,
      port: info.port,
      runtime: 'Node 20',
      monorepo: info.monorepo,
      detectedAt: new Date().toISOString(),
    };
  }

  /**
   * The applications a monorepo holds.
   *
   * A repository that is more than one application — a web front end and an
   * API behind it — is detected as one, and this is where the rest are
   * found: the workspace globs are expanded, and every directory with a
   * package.json is asked what it is. The wizard offers them, so a
   * repository that needs a front end AND a backend leaves the wizard as
   * two deployments instead of half an application.
   */
  async listMonorepoApps(ws: string): Promise<
    Array<{
      path: string;
      name: string;
      framework: string;
      frameworkLabel: string;
    }>
  > {
    const tool = this.detectMonorepo(ws);
    if (!tool) return [];

    const globs: string[] = [];
    if (tool === 'pnpm') {
      // pnpm-workspace.yaml: `packages:` — a small YAML list; parse the
      // entries without pulling in a YAML dependency.
      try {
        const yaml = readFileSync(join(ws, 'pnpm-workspace.yaml'), 'utf-8');
        const inPackages = yaml.split('\n').reduce<string[]>((acc, row) => {
          const match = /^\s*-\s*['"]?([^\s'"]+)['"]?\s*$/.exec(row);
          if (match) acc.push(match[1]);
          return acc;
        }, []);
        globs.push(...inPackages);
      } catch {
        /* no readable pnpm-workspace.yaml */
      }
    }
    const pkg = this.readPackage(ws);
    if (Array.isArray(pkg?.workspaces)) globs.push(...pkg.workspaces);
    else if (
      pkg?.workspaces &&
      typeof pkg.workspaces === 'object' &&
      Array.isArray((pkg.workspaces as any).packages)
    ) {
      globs.push(...(pkg.workspaces as any).packages);
    }

    // Expand the globs. Only the shapes that actually appear in the wild:
    // a literal directory, or one `*` level under a literal root.
    const dirs = new Set<string>();
    for (const pattern of globs) {
      const clean = pattern.replace(/\/+$/, '');
      if (!clean.includes('*')) {
        if (existsSync(join(ws, clean, 'package.json'))) dirs.add(clean);
        continue;
      }
      const [root, leaf] = clean.split('*');
      try {
        for (const entry of readdirSync(join(ws, root || '.'), {
          withFileTypes: true,
        })) {
          if (!entry.isDirectory()) continue;
          if (
            leaf &&
            leaf !== '/' &&
            !leaf
              .replace(/^\/+/, '')
              .split('/')
              .every((part) => !part || part === '*')
          )
            continue;
          const rel = `${root}${entry.name}`;
          if (existsSync(join(ws, rel, 'package.json'))) dirs.add(rel);
        }
      } catch {
        /* the glob's root does not exist */
      }
    }

    const found = await Promise.all(
      Array.from(dirs)
        .sort()
        .map(async (rel) => {
          const appWs = join(ws, rel);
          const appPkg = this.readPackage(appWs);
          const detected = await this.detect(appWs);
          const meta =
            FRAMEWORK_META[detected.framework] ?? FRAMEWORK_META.unknown;
          return {
            path: rel,
            name: appPkg?.name ?? rel.split('/').pop() ?? rel,
            framework: detected.framework,
            frameworkLabel: meta.label,
          };
        }),
    );
    // A workspace member that runs nothing is a library, not an application
    // — the picker is for the things that answer.
    return found.filter((app) => app.framework !== 'unknown');
  }

  // ─── Public BuildProvider interface ────────────────────────────────────────

  async validate(context: BuildContext): Promise<void> {
    // The runner has already fetched the source into context.workspace.
    const detected = await this.detect(context.workspace);
    if (detected.framework === 'unknown') {
      throw new Error(
        'Could not detect a supported framework. ' +
          'Ensure your repository has one of: next.config.js, nuxt.config.ts, astro.config.mjs, vite.config.ts, package.json, or an index.html file. ' +
          'Alternatively, add a Dockerfile and specify its path in Advanced settings.',
      );
    }
    this.logger.log(
      `[NodeBuildpackProvider] Validate OK — detected: ${detected.framework} (port=${detected.port}, outputDir=${detected.outputDir})`,
    );
  }

  async build(context: BuildContext): Promise<BuildResult> {
    const { envVars, buildEnvVars = [], onLog, workspace: ws } = context;
    const startTime = Date.now();
    const logs: string[] = [];

    const addLog = (l: string) => {
      logs.push(l);
      onLog(l);
    };

    try {
      const detected = await this.detect(ws);

      // What the person overrode wins over what the repository says; an
      // absent override lets the buildpack's own detection stand. The
      // Dockerfile generators read the plan's commands, so the override
      // propagates through whichever framework was found.
      const plan: FrameworkInfo = {
        ...detected,
        ...(context.buildCommand ? { buildCommand: context.buildCommand } : {}),
        ...(context.installCommand ? { installCommand: context.installCommand } : {}),
        ...(context.startCommand ? { startCommand: context.startCommand } : {}),
        ...(context.port ? { port: context.port } : {}),
      };
      if (
        plan.buildCommand !== detected.buildCommand ||
        plan.startCommand !== detected.startCommand ||
        plan.installCommand !== detected.installCommand
      ) {
        addLog(
          `[NodeBuildpackProvider] Build settings overridden: install="${plan.installCommand ?? ''}" build="${plan.buildCommand}" start="${plan.startCommand}"`,
        );
      }

      // Write .env file if env vars are present — outside the build context:
      // a `COPY . .` stage must not be able to ship the project's variables
      // into the image. It reaches docker build as the envfile secret; at
      // runtime the container gets its variables from its own environment
      // (docker run -e), so no stage needs the file.
      const envFileWritten = envVars.length > 0;
      // C1: the build-time pool. Merged UNDER the runtime pool for the
      // build stage only (a name the operator set in both wins there —
      // "set it for the build" is the explicit statement), shell-quoted
      // so values with spaces survive the source. The runtime file stays
      // raw K=V for its own consumers; the build stage gets its own
      // secret.
      const buildEnvWritten = buildEnvVars.length > 0;
      let envFile = '';
      let buildEnvFile = '';
      if (envFileWritten || buildEnvWritten) {
        const envDir = `${ws}-env`;
        mkdirSync(envDir, { recursive: true, mode: 0o700 });
        if (envFileWritten) {
          envFile = join(envDir, '.fidscript.env');
          writeFileSync(
            envFile,
            envVars.map((e) => `${e.key}=${e.value}`).join('\n'),
            { mode: 0o600 },
          );
          addLog(
            `[NodeBuildpackProvider] Wrote ${envVars.length} runtime env vars to the build secret`,
          );
        }
        if (buildEnvWritten) {
          const merged = new Map<string, string>();
          for (const e of envVars) merged.set(e.key, e.value);
          for (const e of buildEnvVars) merged.set(e.key, e.value);
          const shellLines: string[] = [];
          let skipped = 0;
          for (const [key, value] of merged) {
            // Shell-exportable names only — anything else is not a shell
            // variable, and no bundler could inline it anyway.
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
              skipped++;
              continue;
            }
            shellLines.push(
              `export ${key}='${String(value).replace(/'/g, "'\\''")}'`,
            );
          }
          buildEnvFile = join(envDir, '.fidscript-build-env.sh');
          writeFileSync(buildEnvFile, shellLines.join('\n') + '\n', {
            mode: 0o600,
          });
          addLog(
            `[NodeBuildpackProvider] Build stage will export ${shellLines.length} var(s) — ` +
              `${buildEnvVars.length} from the build-time pool${skipped ? `, ${skipped} skipped (not a shell-safe name)` : ''} — so a bundler can inline them (VITE_*, NEXT_PUBLIC_*)`,
          );
        }
      }

      // The npm registry the install resolves through, when the deployment
      // carries a token. The platform's own registry proxies the public one
      // and holds the private scopes, so one .npmrc serves both: an
      // application that depends on a platform-private package installs
      // exactly like it does on the machine of whoever published it. Without
      // a token nothing is written — a public application builds as before.
      let npmrcWritten = false;
      const npmToken = envVars.find((e) => e.key === 'NPM_TOKEN')?.value;
      if (npmToken) {
        const registryUrl = (
          envVars.find((e) => e.key === 'NPM_REGISTRY_URL')?.value ||
          process.env.PLATFORM_REGISTRY_URL ||
          'https://registry.fidscript.com'
        ).replace(/\/+$/, '');
        const registryHost = registryUrl.replace(/^https?:\/\//, '');
        writeFileSync(
          join(ws, '.npmrc'),
          [
            `registry=${registryUrl}/`,
            `//${registryHost}/:_authToken=${npmToken}`,
            'always-auth=true',
          ].join('\n'),
          { mode: 0o600 },
        );
        npmrcWritten = true;
        addLog(
          `[NodeBuildpackProvider] Wrote .npmrc — the install resolves through ${registryHost}`,
        );
      }

      // What reaches the install stage is what the generated Dockerfile
      // copies in. A repository that commits its own token-less .npmrc
      // (a scope the registry serves anonymously) installs from it; a
      // deployment that carries NPM_TOKEN gets the one written above.
      const npmrcInContext = npmrcWritten || existsSync(join(ws, '.npmrc'));
      const dockerfile = this.generateDockerfile(plan, context.buildTarget, {
        npmrcInContext,
        npmrcWritten,
        buildEnvSecret: buildEnvWritten,
      });
      const dfPath = join(ws, 'Dockerfile');
      writeFileSync(dfPath, dockerfile, { mode: 0o644 });
      addLog(
        `[NodeBuildpackProvider] Detected framework: ${plan.framework} (${JSON.stringify({ port: plan.port, outputDir: plan.outputDir, buildCmd: plan.buildCommand, startCmd: plan.startCommand, monorepo: plan.monorepo })})`,
      );
      addLog(
        `[NodeBuildpackProvider] Generated Dockerfile for ${plan.framework}`,
      );

      const imageTag = `fidscript/${context.projectSlug}:${context.releaseVersion}`;
      const buildArgs = detected.monorepo
        ? ` --build-arg BUILD_TARGET=${context.buildTarget || 'web'}`
        : '';
      const envSecret = envFile
        ? ` --secret id=envfile,src="${envFile}"`
        : '';
      const buildEnvSecret = buildEnvFile
        ? ` --secret id=buildenvsh,src="${buildEnvFile}"`
        : '';
      addLog(
        `[NodeBuildpackProvider] docker build${buildArgs} -t "${imageTag}" -f "${dfPath}" "${ws}"`,
      );

      try {
        // Asynchronous and streaming: a build can run for fifteen minutes
        // (a cold cache plus `next build` on a small box takes a while), and
        // blocking the api for that long stops every other request —
        // including the one watching this build. Overridable with
        // BUILD_TIMEOUT_MS.
        const buildTimeoutMs = Number(process.env.BUILD_TIMEOUT_MS) || 900_000;
        await this.shell.runStreaming(
          `docker build${buildArgs}${envSecret}${buildEnvSecret} -t "${imageTag}" -f "${dfPath}" "${ws}"`,
          addLog,
          { timeout: buildTimeoutMs },
        );
      } finally {
        // The secrets leave the machine either way the build went.
        if (envFile || buildEnvFile) {
          rmSync(dirname(envFile || buildEnvFile), { recursive: true, force: true });
        }
      }

      return {
        imageTag,
        buildDurationMs: Date.now() - startTime,
        buildLogs: logs.join('\n'),
        success: true,
        // The port the app listens on — the override when one was set, else
        // the detection. The deployment profile's default is only right for
        // Next.js and static sites.
        port: plan.port,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addLog(`[NodeBuildpackProvider] Build error: ${msg}`);
      return {
        imageTag: `fidscript/${context.projectSlug}:${context.releaseVersion}`,
        buildDurationMs: Date.now() - startTime,
        buildLogs: logs.join('\n'),
        success: false,
        error: msg,
      };
    }
  }

  // ─── Framework detection ───────────────────────────────────────────────────

  /**
   * Detect the framework from files in the workspace root.
   * Checks config files first, then package.json scripts, then static HTML.
   */
  private async detect(ws: string): Promise<FrameworkInfo> {
    // 1. Next.js
    if (this.hasConfigFile(ws, 'next.config')) return this.detectNext(ws);

    // 2. Nuxt
    if (this.hasConfigFile(ws, 'nuxt.config')) return this.detectNuxt(ws);

    // 3. Astro
    if (this.hasConfigFile(ws, 'astro.config')) return this.detectAstro(ws);

    // 4. SvelteKit (svelte.config + @sveltejs/kit dependency)
    if (this.hasConfigFile(ws, 'svelte.config'))
      return this.detectSvelteKit(ws);

    // 5. Vite
    if (this.hasConfigFile(ws, 'vite.config')) return this.detectVite(ws);

    // 5b. Python — requirements.txt, pyproject.toml, Pipfile. A repository
    // that carries any of them is a Python application even when a stray
    // package.json sits beside it.
    const python = this.detectPythonMarker(ws);
    if (python) return python;

    // 6. Fall back to package.json script inspection
    if (existsSync(join(ws, 'package.json'))) {
      const pkg = this.readPackage(ws);
      const scripts = pkg?.scripts || {};
      const allScripts = Object.values(scripts).join(' ');

      if (allScripts.includes('next ')) return this.detectNext(ws);
      if (allScripts.includes('nuxt ')) return this.detectNuxt(ws);
      if (allScripts.includes('astro ')) return this.detectAstro(ws);
      if (allScripts.includes('vite ')) return this.detectVite(ws);
      // React Native / Expo — treat as node (expo has its own build system)
      if (
        allScripts.includes('expo ') ||
        pkg?.dependencies?.['expo'] ||
        pkg?.devDependencies?.['expo']
      ) {
        return this.detectNode(ws);
      }
      // Plain Node.js with build/start/dev scripts
      if (scripts.dev || scripts.start || scripts.build)
        return this.detectNode(ws);
    }

    // 7. Static HTML — last resort before unknown
    if (existsSync(join(ws, 'index.html'))) return this.detectStatic();

    // 8. A monorepo root is not itself an application — it holds them. Say
    // so, so the caller can look inside instead of giving up.
    const monorepo = this.detectMonorepo(ws);
    if (monorepo)
      return {
        framework: 'unknown',
        startCommand: '',
        port: 3000,
        outputDir: '',
        monorepo,
      };

    return {
      framework: 'unknown',
      startCommand: '',
      port: 3000,
      outputDir: '',
    };
  }

  /** Check if any of .js/.mjs/.ts/.cjs variants of a config file exist. */
  private hasConfigFile(ws: string, baseName: string): boolean {
    return ['.js', '.mjs', '.ts', '.cjs'].some((ext) =>
      existsSync(join(ws, `${baseName}${ext}`)),
    );
  }

  /** Extract a version string from package.json dependencies/devDependencies. */
  private getVersion(
    pkg: Record<string, any> | null,
    depName: string,
  ): string | undefined {
    if (!pkg || !depName) return undefined;
    const raw = pkg.dependencies?.[depName] || pkg.devDependencies?.[depName];
    if (!raw) return undefined;
    // Strip workspace:, ^, ~, >= prefixes
    const cleaned = raw.replace(/^(workspace:)?[~^>=<\s]+/, '');
    return cleaned || undefined;
  }

  private detectNext(ws: string): FrameworkInfo {
    const monorepo = this.detectMonorepo(ws);
    const pkg = this.readPackage(ws);
    const scripts = pkg?.scripts || {};
    const version = this.getVersion(pkg, 'next');

    if (monorepo === 'turbo' || monorepo === 'pnpm') {
      return {
        framework: 'next',
        // Run the script BY NAME: the raw script content ("turbo build",
        // "next build") names a binary that lives in node_modules/.bin,
        // which is not on a Docker stage's PATH. `npm run build` executes
        // the app's own script through the package manager, which puts
        // .bin on the PATH. A pnpm monorepo's generator swaps in
        // `pnpm run build` for its stage.
        buildCommand: 'npm run build',
        startCommand: 'npx next start',
        port: 3000,
        outputDir: '.next',
        monorepo,
        version,
      };
    }

    return {
      framework: 'next',
      buildCommand: 'npm run build',
      // `next start` as a raw RUN/CMD fails for the same PATH reason —
      // the runner stage runs it through npm, which resolves the .bin.
      startCommand: scripts.start ? 'npm start' : 'npx next start',
      port: 3000,
      outputDir: '.next',
      monorepo,
      version,
    };
  }

  private detectNuxt(ws: string): FrameworkInfo {
    const pkg = this.readPackage(ws);
    const scripts = pkg?.scripts || {};
    return {
      framework: 'nuxt',
      buildCommand: scripts.build ? 'npm run build' : 'npx nuxt build',
      // The nuxt runner is self-contained (.output + node) — a raw
      // `nuxt start` has nothing to resolve in that stage. The default
      // start script IS this, so the fallback and the common case agree.
      startCommand: 'node .output/server/index.mjs',
      port: 3000,
      outputDir: '.output',
      version: this.getVersion(pkg, 'nuxt'),
    };
  }

  private detectAstro(ws: string): FrameworkInfo {
    const pkg = this.readPackage(ws);
    const scripts = pkg?.scripts || {};
    return {
      framework: 'astro',
      buildCommand: scripts.build ? 'npm run build' : 'npx astro build',
      startCommand: scripts.preview || 'npx astro preview --host --port 4321',
      port: 4321,
      outputDir: 'dist',
      version: this.getVersion(pkg, 'astro'),
    };
  }

  private detectSvelteKit(ws: string): FrameworkInfo {
    const pkg = this.readPackage(ws);
    const scripts = pkg?.scripts || {};
    return {
      framework: 'sveltekit',
      buildCommand: scripts.build ? 'npm run build' : 'npx svelte-kit sync && npx vite build',
      startCommand: scripts.preview || 'npx vite preview --host --port 5173',
      port: 5173,
      outputDir: 'build',
      version: this.getVersion(pkg, '@sveltejs/kit'),
    };
  }

  private detectVite(ws: string): FrameworkInfo {
    const pkg = this.readPackage(ws);
    const scripts = pkg?.scripts || {};
    return {
      framework: 'vite',
      buildCommand: scripts.build ? 'npm run build' : 'npx vite build',
      startCommand: scripts.preview || 'npx vite preview --host',
      port: 4173,
      outputDir: 'dist',
      version: this.getVersion(pkg, 'vite'),
    };
  }

  private detectNode(ws: string): FrameworkInfo {
    const pkg = this.readPackage(ws);
    const scripts = pkg?.scripts || {};
    return {
      framework: 'node',
      // A generic node app's build script names .bin tools (tsc, …) —
      // run it by name so the package manager puts them on the PATH.
      buildCommand: scripts.build ? 'npm run build' : undefined,
      startCommand: scripts.start ? 'npm start' : 'node server.js',
      port: 3000,
      outputDir: '.',
    };
  }

  private detectStatic(): FrameworkInfo {
    return {
      framework: 'static',
      startCommand: 'npx serve -s . -l 8080',
      port: 8080,
      outputDir: '.',
    };
  }

  /** The Python application a workspace holds, if it holds one. */
  private detectPythonMarker(ws: string): FrameworkInfo | null {
    const hasRequirements = existsSync(join(ws, 'requirements.txt'));
    const hasPyproject = existsSync(join(ws, 'pyproject.toml'));
    const hasPipfile = existsSync(join(ws, 'Pipfile'));
    const hasManage = existsSync(join(ws, 'manage.py'));
    if (!hasRequirements && !hasPyproject && !hasPipfile) return null;

    const deps = this.readPythonDeps(ws);
    const isDjango = hasManage || deps.some((d) => d.startsWith('django'));
    const isFlask = deps.some((d) => d === 'flask');
    const isFastapi = deps.some((d) => d === 'fastapi' || d === 'uvicorn');

    const install = hasRequirements
      ? 'pip install --no-cache-dir -r requirements.txt'
      : hasPyproject
        ? 'pip install --no-cache-dir .'
        : 'pip install --no-cache-dir pipenv && pipenv install --system --deploy';
    const setInstall = (info: FrameworkInfo): FrameworkInfo => ({
      ...info,
      installCommand: install,
    });

    if (isDjango) {
      const wsgi = this.guessDjangoModule(ws);
      return setInstall({
        framework: 'django',
        startCommand: `gunicorn --workers 2 --threads 4 --bind 0.0.0.0:${'${PORT:-8000}'} ${wsgi}.wsgi:application`,
        port: 8000,
        outputDir: '.',
      });
    }
    if (isFastapi) {
      const module = this.guessPythonModule(ws, ['main', 'app']);
      const app = this.pythonHasText(join(ws, `${module}.py`), '@app.')
        ? module
        : 'main';
      return setInstall({
        framework: 'fastapi',
        startCommand: `uvicorn ${app}:app --host 0.0.0.0 --port ${'${PORT:-8000}'}`,
        port: 8000,
        outputDir: '.',
      });
    }
    if (isFlask) {
      const module = this.guessPythonModule(ws, ['app', 'wsgi', 'server']);
      return setInstall({
        framework: 'flask',
        startCommand: `gunicorn --workers 2 --threads 4 --bind 0.0.0.0:${'${PORT:-8000}'} ${module}:app`,
        port: 8000,
        outputDir: '.',
      });
    }
    return setInstall({
      framework: 'python',
      startCommand: `sh -c "python main.py || python app.py"`,
      port: 8000,
      outputDir: '.',
    });
  }

  /** The dependency names a requirements.txt / pyproject.toml / Pipfile declares. */
  private readPythonDeps(ws: string): string[] {
    const deps: string[] = [];
    try {
      const req = readFileSync(join(ws, 'requirements.txt'), 'utf-8');
      for (const line of req.split('\n')) {
        const name = line
          .trim()
          .split(/[=<>~!\[\s]/)[0]
          .toLowerCase();
        if (name && !name.startsWith('#') && !name.startsWith('-'))
          deps.push(name);
      }
    } catch {
      /* no requirements.txt */
    }
    try {
      const pyproject = readFileSync(join(ws, 'pyproject.toml'), 'utf-8');
      for (const match of pyproject.matchAll(
        /"(?:django|flask|fastapi|uvicorn)[=<>~!][^"]*"/gi,
      )) {
        deps.push(match[0].replace(/["=<>~!].*/, '').toLowerCase());
      }
    } catch {
      /* no pyproject.toml */
    }
    try {
      const pipfile = readFileSync(join(ws, 'Pipfile'), 'utf-8');
      for (const match of pipfile.matchAll(
        /^(?:django|flask|fastapi|uvicorn)\s*=/gim,
      )) {
        deps.push(match[0].split('=')[0].trim().toLowerCase());
      }
    } catch {
      /* no Pipfile */
    }
    return deps;
  }

  /** The Django settings module: the directory whose settings.py sits next to manage.py. */
  private guessDjangoModule(ws: string): string {
    try {
      const entries = readdirSync(ws, { withFileTypes: true });
      for (const entry of entries) {
        if (
          entry.isDirectory() &&
          existsSync(join(ws, entry.name, 'settings.py'))
        ) {
          return entry.name;
        }
      }
      // manage.py names it: `os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'x.wsgi...')`
      const manage = readFileSync(join(ws, 'manage.py'), 'utf-8');
      const match =
        /DJANGO_SETTINGS_MODULE['"],\s*['"]([A-Za-z0-9_.]+)\.wsgi/.exec(manage);
      if (match) return match[1];
    } catch {
      /* fall through */
    }
    return 'app';
  }

  /** The most likely application module, by the names Python servers use. */
  private guessPythonModule(ws: string, candidates: string[]): string {
    for (const candidate of candidates) {
      for (const ext of ['.py', '/__init__.py']) {
        if (existsSync(join(ws, `${candidate}${ext}`))) return candidate;
      }
    }
    return candidates[0];
  }

  private pythonHasText(path: string, needle: string): boolean {
    try {
      return readFileSync(path, 'utf-8').includes(needle);
    } catch {
      return false;
    }
  }

  /**
   * Detect monorepo tool from workspace root files.
   * Priority: pnpm-lock.yaml > turbo.json > nx.json > lerna > npm workspaces.
   * A repo can have both turbo.json AND pnpm-lock.yaml — pnpm wins for install
   * (npm can't handle workspace:* deps) but turbo still orchestrates builds.
   */
  private detectMonorepo(ws: string): string | undefined {
    if (existsSync(join(ws, 'pnpm-lock.yaml'))) return 'pnpm';
    if (existsSync(join(ws, 'turbo.json'))) return 'turbo';
    if (existsSync(join(ws, 'nx.json'))) return 'nx';
    if (existsSync(join(ws, 'lerna.json'))) return 'lerna';
    const pkg = this.readPackage(ws);
    if (pkg?.workspaces) return 'npm';
    return undefined;
  }

  private readPackage(ws: string): Record<string, any> | null {
    const pkgPath = join(ws, 'package.json');
    if (!existsSync(pkgPath)) return null;
    try {
      return JSON.parse(readFileSync(pkgPath, 'utf-8'));
    } catch {
      return null;
    }
  }

  // ─── Dockerfile generation ─────────────────────────────────────────────────

  private generateDockerfile(
    info: FrameworkInfo,
    buildTarget?: string,
    ctx?: DockerfileContext,
  ): string {
    switch (info.framework) {
      case 'next':
        return this.dockerfileNext(info, buildTarget, ctx);
      case 'nuxt':
        return this.dockerfileNuxt(info, ctx);
      case 'astro':
        return this.dockerfileStaticLike(info, ctx);
      case 'sveltekit':
        return this.dockerfileSvelteKit(info, ctx);
      case 'vite':
        return this.dockerfileVite(info, ctx);
      case 'static':
        return this.dockerfileStatic(ctx);
      case 'django':
      case 'flask':
      case 'fastapi':
      case 'python':
        return this.dockerfilePython(info, ctx);
      case 'node':
      default:
        return this.dockerfileNode(info, ctx);
    }
  }

  /**
   * The .npmrc into the install stage, when one is in the build context.
   * A stage that copies only the manifests would otherwise install through
   * the default registry, and a private scoped package 404s there — the
   * token in the .npmrc matters exactly in that case.
   */
  private npmrcCopy(ctx?: DockerfileContext): string {
    return ctx?.npmrcInContext ? 'COPY .npmrc ./\n' : '';
  }

  /**
   * The build-only files a stage that carries the whole context must drop
   * before the image takes its final shape: the .npmrc the provider
   * generated (it holds the registry token). The environment file is
   * never in the context, and a repository's own committed .npmrc is not
   * a secret — only the one the provider wrote is.
   */
  private scrubBuildFiles(ctx?: DockerfileContext): string {
    return ctx?.npmrcWritten ? 'RUN rm -f .npmrc\n' : '';
  }

  /**
   * The build-stage RUN for a command that must SEE the project's
   * environment (C1): when the build-env secret is mounted, the command
   * runs under `sh -c 'set -a; . /fidscript/.env; set +a; …'` so the
   * variables are live in the shell — a bundler's build step inlines
   * them (VITE_* → `import.meta.env`, NEXT_PUBLIC_* → `process.env`).
   *
   * The secret is a shell-sourced `export KEY='value'` file written
   * OUTSIDE the build context (the same discipline as the runtime
   * envfile), so a `COPY . .` stage can never ship it into the image;
   * BuildKit discards it the moment the RUN completes. It is a SEPARATE
   * secret (`buildenvsh`) from the raw `envfile`: the runtime file is
   * K=V lines for `docker run -e` consumers, and sourcing unquoted
   * values would misparse the first one that contains a space. Without
   * a secret the command runs plain, exactly as before.
   */
  private buildRun(command: string, ctx?: DockerfileContext): string {
    if (!ctx?.buildEnvSecret) return `RUN ${command}`;
    // A separate, shell-safe secret (export lines, values quoted) — the
    // runtime `envfile` secret stays raw K=V for its own consumers, and
    // sourcing unquoted values would misparse the first one with a space.
    return (
      `RUN --mount=type=secret,id=buildenvsh,target=/fidscript/build-env.sh \\\n` +
      `    sh -c 'set -a; . /fidscript/build-env.sh 2>/dev/null || true; set +a; ${command}'`
    );
  }

  // ── Next.js ──

  private dockerfileNext(
    info: FrameworkInfo,
    buildTarget?: string,
    ctx?: DockerfileContext,
  ): string {
    if (info.monorepo === 'turbo' || info.monorepo === 'pnpm') {
      return this.dockerfileNextMonorepo(info, buildTarget, ctx);
    }
    const installCmd = `npm ci || npm install --legacy-peer-deps`;
    return `
# ─── Stage 1: Dependencies ───────────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
${this.npmrcCopy(ctx)}
RUN ${installCmd}

# ─── Stage 2: Build ──────────────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx next telemetry disable 2>/dev/null || true
${this.buildRun(info.buildCommand || 'npm run build', ctx)}

# ─── Stage 3: Runtime ────────────────────────────────────────────────────
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && \\
    adduser --system --uid 1001 fidscript
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
EXPOSE ${info.port}
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \\
  CMD wget -S -O /dev/null -T 5 http://localhost:${info.port}/ 2>&1 | grep -m1 -oE "HTTP/[0-9.]+ [0-9]{3}" | grep -oE "[0-9]{3}$" | grep -qE "^[23]" || exit 1
USER fidscript
CMD ["sh", "-c", "${info.startCommand}"]
`;
  }

  private dockerfileNextMonorepo(
    info: FrameworkInfo,
    buildTarget?: string,
    ctx?: DockerfileContext,
  ): string {
    const isPnpm = info.monorepo === 'pnpm';
    const target = buildTarget || 'web';
    const installCmd = isPnpm
      ? `corepack enable && corepack prepare pnpm@latest --activate && pnpm install --ignore-scripts`
      : `npm ci || npm install --legacy-peer-deps`;
    const activatePnpm = isPnpm
      ? `corepack enable && corepack prepare pnpm@latest --activate`
      : 'true';
    const buildCmd = isPnpm
      ? `pnpm run build`
      : `${info.buildCommand || 'npm run build'}`;
    // The pnpm build copies the context whole (workspaces need it), so the
    // .npmrc rides along; the npm build copies only the root manifests,
    // which get the .npmrc on its own line.
    const depsCopy = isPnpm
      ? 'COPY . .'
      : 'COPY package.json package-lock.json* ./';
    const depsNpmrc = isPnpm ? '' : this.npmrcCopy(ctx);
    const scrub = this.scrubBuildFiles(ctx);
    return `
# ─── Stage 1: Install monorepo deps ─────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
${depsCopy}
${depsNpmrc}
RUN ${installCmd}

# ─── Stage 2: Build ──────────────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
${this.buildRun(`${activatePnpm} && npx next telemetry disable 2>/dev/null || true && ${buildCmd}`, ctx)}
${scrub}

# ─── Stage 3: Runtime ────────────────────────────────────────────────────
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && \\
    adduser --system --uid 1001 fidscript
COPY --from=builder /app .
EXPOSE ${info.port}
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \\
  CMD wget -S -O /dev/null -T 5 http://localhost:${info.port}/ 2>&1 | grep -m1 -oE "HTTP/[0-9.]+ [0-9]{3}" | grep -oE "[0-9]{3}$" | grep -qE "^[23]" || exit 1
USER fidscript
CMD ["sh", "-c", "${info.startCommand}"]
`;
  }

  // ── Nuxt ──

  private dockerfileNuxt(info: FrameworkInfo, ctx?: DockerfileContext): string {
    const installCmd = `npm ci || npm install --legacy-peer-deps`;
    return `
# ─── Stage 1: Dependencies ───────────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
${this.npmrcCopy(ctx)}
RUN ${installCmd}

# ─── Stage 2: Build ──────────────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
${this.buildRun('npm run build', ctx)}

# ─── Stage 3: Runtime ────────────────────────────────────────────────────
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && \\
    adduser --system --uid 1001 fidscript
COPY --from=builder /app/.output ./.output
COPY --from=builder /app/nuxt.config.ts ./
EXPOSE ${info.port}
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \\
  CMD wget -S -O /dev/null -T 5 http://localhost:${info.port}/ 2>&1 | grep -m1 -oE "HTTP/[0-9.]+ [0-9]{3}" | grep -oE "[0-9]{3}$" | grep -qE "^[23]" || exit 1
USER fidscript
CMD ["sh", "-c", "${info.startCommand}"]
`;
  }

  // ── Astro (static output → served by `serve`) ──

  private dockerfileStaticLike(
    info: FrameworkInfo,
    ctx?: DockerfileContext,
  ): string {
    const installCmd = `npm ci || npm install --legacy-peer-deps`;
    return `
# ─── Stage 1: Dependencies ───────────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
${this.npmrcCopy(ctx)}
RUN ${installCmd}

# ─── Stage 2: Build ──────────────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
${this.buildRun(info.buildCommand || 'npm run build', ctx)}

# ─── Stage 3: Runtime (static file server) ───────────────────────────────
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN npm install -g serve && \\
    addgroup --system --gid 1001 nodejs && \\
    adduser --system --uid 1001 fidscript
COPY --from=builder /app/${info.outputDir} ./
EXPOSE ${info.port}
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \\
  CMD wget -S -O /dev/null -T 5 http://localhost:${info.port}/ 2>&1 | grep -m1 -oE "HTTP/[0-9.]+ [0-9]{3}" | grep -oE "[0-9]{3}$" | grep -qE "^[23]" || exit 1
USER fidscript
CMD ["sh", "-c", "npx serve -s . -l ${info.port}"]
`;
  }

  // ── SvelteKit (adapter-node → node server) ──

  private dockerfileSvelteKit(
    info: FrameworkInfo,
    ctx?: DockerfileContext,
  ): string {
    const installCmd = `npm ci || npm install --legacy-peer-deps`;
    return `
# ─── Stage 1: Dependencies ───────────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
${this.npmrcCopy(ctx)}
RUN ${installCmd}

# ─── Stage 2: Build ──────────────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
${this.buildRun(info.buildCommand || 'npm run build', ctx)}

# ─── Stage 3: Runtime ────────────────────────────────────────────────────
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && \\
    adduser --system --uid 1001 fidscript
COPY --from=builder /app/${info.outputDir} ./${info.outputDir}
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
EXPOSE ${info.port}
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \\
  CMD wget -S -O /dev/null -T 5 http://localhost:${info.port}/ 2>&1 | grep -m1 -oE "HTTP/[0-9.]+ [0-9]{3}" | grep -oE "[0-9]{3}$" | grep -qE "^[23]" || exit 1
USER fidscript
CMD ["sh", "-c", "node ${info.outputDir}/index.js"]
`;
  }

  // ── Vite ──

  private dockerfileVite(info: FrameworkInfo, ctx?: DockerfileContext): string {
    const installCmd = `npm ci || npm install --legacy-peer-deps`;
    return `
# ─── Stage 1: Dependencies ───────────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
${this.npmrcCopy(ctx)}
RUN ${installCmd}

# ─── Stage 2: Build ──────────────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
${this.buildRun(info.buildCommand || 'npm run build', ctx)}

# ─── Stage 3: Runtime (static file server) ───────────────────────────────
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN npm install -g serve && \\
    addgroup --system --gid 1001 nodejs && \\
    adduser --system --uid 1001 fidscript
COPY --from=builder /app/${info.outputDir} ./
EXPOSE ${info.port}
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \\
  CMD wget -S -O /dev/null -T 5 http://localhost:${info.port}/ 2>&1 | grep -m1 -oE "HTTP/[0-9.]+ [0-9]{3}" | grep -oE "[0-9]{3}$" | grep -qE "^[23]" || exit 1
USER fidscript
CMD ["sh", "-c", "npx serve -s . -l ${info.port}"]
`;
  }

  // ── Node.js custom ──

  private dockerfileNode(info: FrameworkInfo, ctx?: DockerfileContext): string {
    const installCmd = `npm ci || npm install --legacy-peer-deps`;
    const buildStep = info.buildCommand ? this.buildRun(info.buildCommand, ctx) : '';
    return `
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json* ./
${this.npmrcCopy(ctx)}
RUN ${installCmd}
COPY . .
${this.scrubBuildFiles(ctx)}
${buildStep}
EXPOSE ${info.port}
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \\
  CMD wget -S -O /dev/null -T 5 http://localhost:${info.port}/ 2>&1 | grep -m1 -oE "HTTP/[0-9.]+ [0-9]{3}" | grep -oE "[0-9]{3}$" | grep -qE "^[23]" || exit 1
CMD ["sh", "-c", "${info.startCommand}"]
`;
  }

  // ── Python — Django, Flask, FastAPI, and plain services ──

  /**
   * One runtime for the Python family. The start command differs (gunicorn
   * for the WSGI pair, uvicorn for FastAPI); the shape is the same: slim
   * image, dependencies, the process bound to the port the platform
   * health-checks.
   */
  private dockerfilePython(info: FrameworkInfo, ctx?: DockerfileContext): string {
    return `
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PORT=${info.port}
COPY requirements.txt* pyproject.toml* Pipfile* ./
RUN ${info.installCommand ?? 'pip install --no-cache-dir -r requirements.txt'}
COPY . .
${this.scrubBuildFiles(ctx)}
EXPOSE ${info.port}
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:${'${PORT:-8000}'}')" || exit 1
CMD ["sh", "-c", "${info.startCommand}"]
`;
  }

  /** The dependency install the repository asks for, in the order it asks. */
  private pythonInstallCommand(): string {
    // The workspace was copied whole: requirements.txt wins when present,
    // pyproject next, Pipfile last — the same order detection read them.
    return 'pip install --no-cache-dir -r requirements.txt 2>/dev/null || pip install --no-cache-dir . 2>/dev/null || pip install --no-cache-dir pipenv && pipenv install --system --deploy';
  }

  // ── Static HTML ──

  private dockerfileStatic(ctx?: DockerfileContext): string {
    return `
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN npm install -g serve
COPY . .
${this.scrubBuildFiles(ctx)}
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \\
  CMD wget -S -O /dev/null -T 5 http://localhost:8080/ 2>&1 | grep -m1 -oE "HTTP/[0-9.]+ [0-9]{3}" | grep -oE "[0-9]{3}$" | grep -qE "^[23]" || exit 1
CMD ["sh", "-c", "npx serve -s . -l 8080"]
`;
  }
}
