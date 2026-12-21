import {
  IsString,
  IsOptional,
  IsNumber,
  IsArray,
  IsIn,
  IsBoolean,
  IsEnum,
  ValidateNested,
  Max,
  Min,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  EnvRequirement,
  EnvGateMode,
} from '@/modules/deployments/env/types';

/**
 * One row of the operator's own requirements manifest.
 *
 * The names and the metadata only: which variable, whether the deployment
 * may not proceed without it, and the stage at which it is needed. The
 * value of the variable is set in the (encrypted) project environment and
 * never travels here — the manifest is a promise about a name, not a
 * secret under a name.
 */
export class EnvRequirementDto {
  @ApiPropertyOptional({ description: 'The variable name, e.g. "DATABASE_URL".' })
  @IsString()
  key: string;

  @ApiPropertyOptional({ description: 'Whether the deployment may not proceed without it.' })
  @IsBoolean()
  @IsOptional()
  required?: boolean;

  @ApiPropertyOptional({ description: 'The stage it is needed at: build, runtime, or both.' })
  @IsEnum(['build', 'runtime', 'both'])
  @IsOptional()
  stage?: EnvRequirement['stage'];

  @ApiPropertyOptional({ description: 'Who may read its value: public, private, or internal.' })
  @IsEnum(['public', 'private', 'internal'])
  @IsOptional()
  visibility?: EnvRequirement['visibility'];

  @ApiPropertyOptional({ description: 'A short note an operator can read.' })
  @IsString()
  @IsOptional()
  note?: string;
}
/**
 * Update build configuration.
 *
 * `buildTarget` (the monorepo app root) and `startupTimeoutSeconds` were the
 * only fields the runner consumed. The commands are now consumed too — but
 * they are **overrides**: when they are absent the buildpack re-derives
 * everything from the repository's own package.json, so a deployment still
 * works for any app without anybody typing a command.
 */
export class UpdateBuildConfigDto {
  @ApiPropertyOptional({ description: 'Monorepo app root for turbo/nx (e.g. "apps/web", "packages/frontend")' })
  @IsString()
  @IsOptional()
  buildTarget?: string;

  @ApiPropertyOptional({ description: 'Seconds to wait for the container to become healthy before marking FAILED' })
  @IsNumber()
  @IsOptional()
  startupTimeoutSeconds?: number;

  @ApiPropertyOptional({
    description:
      'The variables the build cannot run without. A deployment that is missing ' +
      'one of them fails before the build starts, naming the variable.',
    type: [String],
  })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  requiredEnvVars?: string[];

  @ApiPropertyOptional({
    description:
      'The environment gate: what a missing required variable may do to a ' +
      'deployment. "fail" stops the build naming it (the default for new ' +
      'projects); "warn" proceeds and says so in the log; "off" turns off ' +
      'the auto-discovered enforcement only — the operator manifest and the ' +
      'Docker engine still bind.',
    enum: ['fail', 'warn', 'off'],
  })
  @IsIn(['fail', 'warn', 'off'])
  @IsOptional()
  envGate?: EnvGateMode;

  @ApiPropertyOptional({
    description:
      'The operator own requirements, on top of what the repository declares. ' +
      'Names and metadata only; the values live in the project environment. ' +
      'An empty array clears the manifest.',
    type: [EnvRequirementDto],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EnvRequirementDto)
  @IsOptional()
  envRequirements?: EnvRequirementDto[];

  @ApiPropertyOptional({ description: 'Override: the dependency install command (e.g. "npm ci")' })
  @IsString()
  @IsOptional()
  installCommand?: string;

  @ApiPropertyOptional({ description: 'Override: the build command (e.g. "next build")' })
  @IsString()
  @IsOptional()
  buildCommand?: string;

  @ApiPropertyOptional({ description: 'Override: the start command (e.g. "npx next start")' })
  @IsString()
  @IsOptional()
  startCommand?: string;

  @ApiPropertyOptional({ description: 'Override: the port the application listens on (1024–65535)' })
  @IsNumber()
  @Min(1024)
  @Max(65535)
  @IsOptional()
  port?: number;

  /**
   * The container's ceilings. The host runs the platform and every project
   * on it, so a project's application gets a ceiling, not a promise: unset
   * means the platform default (512 MB / one core), and the bounds here are
   * the most a project may ever claim.
   */
  @ApiPropertyOptional({
    description: 'Container memory ceiling, in MB (128–8192). Unset: the platform default (512).',
  })
  @IsNumber()
  @Min(128)
  @Max(8192)
  @IsOptional()
  memoryLimitMb?: number;

  @ApiPropertyOptional({
    description: 'Container CPU ceiling, in millicpus (50–8000; 1000 = one core). Unset: the platform default (1000).',
  })
  @IsNumber()
  @Min(50)
  @Max(8000)
  @IsOptional()
  cpuLimitMillicpu?: number;

  // ── Replacement doctrine (blue-green) ───────────────────────────────────
  // How this project's versions replace each other in production. Read at
  // deployment time: a switch changes the NEXT deployment, not the one in
  // flight. "recreate" is today's hard cut; "blue_green" runs the next
  // version as an unrouted candidate, verifies it in isolation, and flips
  // the traffic in one step while the previous version is drained and kept
  // for the rollback window.
  @ApiPropertyOptional({
    description:
      'How versions replace each other in production: "recreate" (stop the old, start the new — downtime expected) or "blue_green" (verify a side-by-side candidate, then flip traffic with the previous version drained and kept).',
    enum: ['recreate', 'blue_green'],
  })
  @IsIn(['recreate', 'blue_green'])
  @IsOptional()
  strategy?: string;

  @ApiPropertyOptional({
    description:
      'Blue-green, expand phase: the command run inside the candidate against the shared database BEFORE its readiness is judged (add, never drop). A failure blocks the promotion; production is untouched. A rollback of the application never rolls this back — contracting is a later, deliberate deployment.',
  })
  @IsString()
  @IsOptional()
  migrateCommand?: string;

  @ApiPropertyOptional({
    description:
      'Blue-green, smoke test: a command run inside the candidate after it is healthy ("the critical routes work"). A failure blocks the promotion.',
  })
  @IsString()
  @IsOptional()
  verifyCommand?: string;

  @ApiPropertyOptional({
    description:
      'Blue-green: promote as soon as verification passes. False = the verified candidate holds at "awaiting promotion" until the owner presses Promote.',
  })
  @IsBoolean()
  @IsOptional()
  autoPromote?: boolean;

  @ApiPropertyOptional({
    description:
      'Blue-green: how long in-flight connections on the drained previous version get to finish, in seconds (5–600).',
  })
  @IsNumber()
  @Min(5)
  @Max(600)
  @IsOptional()
  drainSeconds?: number;

  @ApiPropertyOptional({
    description:
      'Blue-green: how long the drained previous version is kept for a fast rollback, in minutes (5–1440). Inside the window a rollback is a container start; after it, the stored image is re-run.',
  })
  @IsNumber()
  @Min(5)
  @Max(1440)
  @IsOptional()
  rollbackWindowMinutes?: number;

  @ApiPropertyOptional({
    description:
      'Blue-green: automatically roll back when the new version breaks inside the verification window.',
  })
  @IsBoolean()
  @IsOptional()
  autoRollback?: boolean;

  @ApiPropertyOptional({
    description:
      'Blue-green: the post-promotion watch window, in seconds (60–3600).',
  })
  @IsNumber()
  @Min(60)
  @Max(3600)
  @IsOptional()
  verificationWindowSeconds?: number;

  @ApiPropertyOptional({
    description:
      'Blue-green: the 5xx share of the live host\'s requests (in percent, 1–90) above which the monitor calls the version broken.',
  })
  @IsNumber()
  @Min(1)
  @Max(90)
  @IsOptional()
  verificationErrorRatePct?: number;

  @ApiPropertyOptional({
    description:
      'Blue-green: the minimum request count the 5xx verdict needs before it may fire (5–100000).',
  })
  @IsNumber()
  @Min(5)
  @Max(100000)
  @IsOptional()
  verificationMinSamples?: number;

  @ApiPropertyOptional({
    description:
      'What host resource pressure does to a queued candidate: "wait" (hold, retry when the host recovers) or "fail" (record the reason).',
    enum: ['wait', 'fail'],
  })
  @IsIn(['wait', 'fail'])
  @IsOptional()
  resourceGuard?: string;
}
