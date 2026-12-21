import { Injectable, Logger } from '@nestjs/common';
import { execFileSync } from 'child_process';
import { DockerCommandService } from './docker-command.service';
import { recordStage } from './stage-log';
import { PrismaService } from '@/prisma/prisma.service';
import { scrubSecrets } from './scrub-secrets';

/**
 * DeploymentVerificationService — the blue-green gate.
 *
 * A candidate runs next to production INVISIBLE to the edge. The only thing
 * that stands between "verified" and "promoted" is this service: the app is
 * up, it is not crash-looping, the database accepted the expand phase, the
 * readiness path answers, and the operator's own smoke test passed. Every
 * gate that fails throws with a reason the timeline can carry — and the
 * cost of a false promotion is zero, because production never moved.
 *
 * The gates run as hooks handed to the runner: `beforeHealth` between the
 * container's start and its health wait (the expand phase must run BEFORE
 * the new version's readiness is judged, not after), `afterHealth` for the
 * smoke test. A recreate deployment hands no hooks at all — the gate does
 * not exist where there is no candidate to verify.
 */
@Injectable()
export class DeploymentVerificationService {
  private readonly logger = new Logger(DeploymentVerificationService.name);
  /** The app bouncing this many times before it answers is a crash loop, not a slow start. */
  private static readonly CRASH_LOOP_RESTARTS = 3;
  /**
   * A migration step may legitimately be long (backfills): ten minutes,
   * then the verdict is "this expand does not finish in reasonable time",
   * which the owner sees as a failed candidate, not a hung deployment.
   */
  private static readonly EXEC_TIMEOUT_MS = 600_000;

  constructor(
    private prisma: PrismaService,
    private cmd: DockerCommandService,
  ) {}

  /**
   * The two hook points for a blue-green candidate, built from the project's
   * BuildConfig. `buildConfig` null or strategy recreate → no hooks.
   */
  candidateGates(opts: {
    deploymentId: string;
    buildConfig: {
      migrateCommand?: string | null;
      verifyCommand?: string | null;
    } | null;
  }): {
    beforeHealth: (containerName: string, addLog: (line: string) => void) => Promise<void>;
    afterHealth: (containerName: string, addLog: (line: string) => void) => Promise<void>;
  } {
    const migrateCommand = opts.buildConfig?.migrateCommand?.trim();
    const verifyCommand = opts.buildConfig?.verifyCommand?.trim();

    return {
      beforeHealth: async (containerName, addLog) => {
        await recordStage(this.prisma, opts.deploymentId, 'candidate');
        const restarts = this.restartCount(containerName);
        if (restarts >= DeploymentVerificationService.CRASH_LOOP_RESTARTS) {
          const tail = this.logTail(containerName, 20);
          addLog(`[verify] Candidate crash-looped (${restarts} restarts) — not promoting`);
          throw new Error(
            `The candidate restart looped ${restarts} times before it could be verified — the expansion is blocked, production is untouched.\nLogs:\n${tail}`,
          );
        }
        if (!migrateCommand) return;
        // Expand phase: ADD to the shared schema, never drop. Runs against
        // the database production is reading, so a destructive step here
        // is a production incident the owner typed themselves — the gate
        // blocks on exit code, it does not second-guess the command.
        await recordStage(this.prisma, opts.deploymentId, 'migrating');
        addLog('[verify] Running the expand-phase migration…');
        this.execInContainer(containerName, migrateCommand, addLog);
        addLog('[verify] Expand phase complete');
      },

      afterHealth: async (containerName, addLog) => {
        await recordStage(this.prisma, opts.deploymentId, 'verifying');
        if (!verifyCommand) return;
        addLog('[verify] Running the smoke test…');
        this.execInContainer(containerName, verifyCommand, addLog);
        addLog('[verify] Smoke test passed');
      },
    };
  }

  /**
   * `docker exec` of a verification command inside the candidate. The
   * command runs through the container's own `sh -c` — a distroless
   * image without a shell says so in the failure, it does not hang.
   * Output is scrubbed before it reaches the log or the reason: the
   * command may echo the very secrets it was given.
   */
  private execInContainer(
    containerName: string,
    command: string,
    addLog: (line: string) => void,
  ): void {
    let stdout = '';
    let stderr = '';
    try {
      const out = execFileSync('docker', ['exec', containerName, 'sh', '-c', command], {
        timeout: DeploymentVerificationService.EXEC_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 4 * 1024 * 1024,
      } as any)
        .toString();
      stdout = out;
    } catch (err) {
      const e = err as { stdout?: Buffer; stderr?: Buffer; message?: string };
      stdout = e.stdout?.toString() ?? '';
      stderr = e.stderr?.toString() ?? '';
      const combined = scrubSecrets(`${stdout}\n${stderr}`).trim();
      const tail = combined.length > 2000 ? `…(earlier output was truncated)\n${combined.slice(-2000)}` : combined;
      const timedOut = /timeout|ETIMEDOUT/i.test(e.message ?? '');
      throw new Error(
        timedOut
          ? `The verification command did not finish within ${Math.round(DeploymentVerificationService.EXEC_TIMEOUT_MS / 60000)} minutes — the expansion is blocked, production is untouched.`
          : `The verification command failed (exit ${(err as any).status ?? 'unknown'}).\n${tail}`,
      );
    }
    // Success: the output goes on the timeline, scrubbed — a migration log
    // is the first thing an owner reads when a candidate misbehaves.
    const scrubbed = scrubSecrets(stdout).trim();
    if (scrubbed) {
      for (const line of scrubbed.split('\n').slice(-50)) addLog(`[verify] ${line}`);
    }
  }

  private restartCount(containerName: string): number {
    try {
      return Number(
        this.cmd.exec(
          `docker inspect -f '{{.RestartCount}}' ${containerName} 2>/dev/null`,
        ).trim(),
      ) || 0;
    } catch {
      return 0;
    }
  }

  private logTail(containerName: string, lines: number): string {
    try {
      return scrubSecrets(this.cmd.exec(`docker logs --tail ${lines} ${containerName} 2>&1`));
    } catch {
      return '(no logs available)';
    }
  }
}
