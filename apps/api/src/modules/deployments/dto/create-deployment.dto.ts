import { IsString, IsOptional, IsEnum, ValidateNested, IsObject } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum SourceType {
  GIT = 'git',
  ARCHIVE = 'archive',
}

export class GitSourceDto {
  @ApiPropertyOptional({ description: 'Git repo URL' })
  @IsString()
  @IsOptional()
  url?: string;

  @ApiPropertyOptional({ description: 'Deploy key or token (optional for public repos)' })
  @IsString()
  @IsOptional()
  credentials?: string;

  @ApiPropertyOptional({ default: 'main' })
  @IsString()
  @IsOptional()
  branch?: string;

  @ApiPropertyOptional({ description: 'Exact commit SHA to build. When set, the build checks out that commit instead of the branch tip; CI can rebuild any known commit.' })
  @IsString()
  @IsOptional()
  sha?: string;

  @ApiPropertyOptional({ description: 'Path to Dockerfile (relative to repo root). Overrides auto-detection.' })
  @IsString()
  @IsOptional()
  dockerfilePath?: string;
}

export class ArchiveSourceDto {
  @ApiPropertyOptional({ description: 'Bucket ID in storage' })
  @IsString()
  @IsOptional()
  bucketId?: string;

  @ApiPropertyOptional({ description: 'Object key in the bucket' })
  @IsString()
  @IsOptional()
  objectKey?: string;

  @ApiPropertyOptional({ description: 'Path to Dockerfile in archive (relative to archive root). Overrides auto-detection.' })
  @IsString()
  @IsOptional()
  dockerfilePath?: string;
}

export class DeploymentSourceDto {
  @ApiProperty({ enum: SourceType })
  @IsEnum(SourceType)
  type!: SourceType;

  @ApiPropertyOptional({ type: GitSourceDto })
  @ValidateNested()
  @Type(() => GitSourceDto)
  @IsOptional()
  git?: GitSourceDto;

  @ApiPropertyOptional({ type: ArchiveSourceDto })
  @ValidateNested()
  @Type(() => ArchiveSourceDto)
  @IsOptional()
  archive?: ArchiveSourceDto;
}

export class CreateDeploymentDto {
  @ApiPropertyOptional({ description: 'Source to deploy (git repo or archive from storage)' })
  @ValidateNested()
  @Type(() => DeploymentSourceDto)
  @IsOptional()
  source?: DeploymentSourceDto;

  @ApiPropertyOptional({ default: 'main' })
  @IsString()
  @IsOptional()
  branch?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  commitSha?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  commitMessage?: string;

  @ApiPropertyOptional({ description: 'Environment variables to inject at build and runtime. Overrides project-level env vars.' })
  @IsObject()
  @IsOptional()
  envVars?: Record<string, string>;

  @ApiPropertyOptional({
    description:
      'Subdomain under {slug}.{platformDomain} to serve this deployment from. ' +
      'The matching Domain record is created and pointed at the deployment.',
  })
  @IsString()
  @IsOptional()
  subdomain?: string;

  @ApiPropertyOptional({
    description: 'An existing Domain in this project to point at this deployment.',
  })
  @IsString()
  @IsOptional()
  domainId?: string;

  @ApiPropertyOptional({
    description:
      'Where this deployment came from: the queue records it on the row. ' +
      "'git-push' — a GitHub push; 'retry' — a re-run of a failed deployment; 'manual' — anything else.",
  })
  @IsString()
  @IsOptional()
  triggerSource?: string;

  @ApiPropertyOptional({
    description:
      'The deployment id a retry re-runs: its failed build. Recorded on the row as retriedFrom.',
  })
  @IsString()
  @IsOptional()
  retriedFrom?: string;
}
