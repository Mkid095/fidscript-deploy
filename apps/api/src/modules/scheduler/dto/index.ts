import { IsString, IsOptional, IsBoolean, IsNumber, IsObject, IsArray } from 'class-validator';

export class CreateCronJobDto {
  @IsString()
  name!: string;

  @IsString()
  cronExpression!: string; // validated at service layer via cron.CronTime

  @IsString()
  @IsOptional()
  timezone?: string;

  @IsString()
  @IsOptional()
  endpoint?: string;

  @IsString()
  @IsOptional()
  httpMethod?: string;

  /** Extra headers the http action sends, as `{ key, value }[]`. */
  @IsArray()
  @IsOptional()
  httpHeaders?: Array<{ key: string; value: string }>;

  @IsString()
  @IsOptional()
  functionId?: string;

  @IsString()
  @IsOptional()
  actionType?: string;

  @IsObject()
  @IsOptional()
  emailConfig?: Record<string, unknown>;

  @IsObject()
  @IsOptional()
  queueConfig?: Record<string, unknown>;

  @IsObject()
  @IsOptional()
  payload?: Record<string, unknown>;

  @IsBoolean()
  @IsOptional()
  enabled?: boolean;

  @IsNumber()
  @IsOptional()
  retryAttempts?: number;

  @IsNumber()
  @IsOptional()
  retryDelaySeconds?: number;

  @IsNumber()
  @IsOptional()
  timeoutSeconds?: number;
}

export class UpdateCronJobDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  cronExpression?: string; // validated at service layer via cron.CronTime

  @IsString()
  @IsOptional()
  timezone?: string;

  @IsString()
  @IsOptional()
  endpoint?: string;

  @IsString()
  @IsOptional()
  httpMethod?: string;

  /** Extra headers the http action sends, as `{ key, value }[]`. */
  @IsArray()
  @IsOptional()
  httpHeaders?: Array<{ key: string; value: string }>;

  @IsString()
  @IsOptional()
  functionId?: string;

  @IsString()
  @IsOptional()
  actionType?: string;

  @IsObject()
  @IsOptional()
  emailConfig?: Record<string, unknown>;

  @IsObject()
  @IsOptional()
  queueConfig?: Record<string, unknown>;

  @IsObject()
  @IsOptional()
  payload?: Record<string, unknown>;

  @IsBoolean()
  @IsOptional()
  enabled?: boolean;

  @IsNumber()
  @IsOptional()
  retryAttempts?: number;

  @IsNumber()
  @IsOptional()
  retryDelaySeconds?: number;

  @IsNumber()
  @IsOptional()
  timeoutSeconds?: number;
}

export class TriggerCronJobDto {
  @IsObject()
  @IsOptional()
  payload?: Record<string, unknown>;
}

export class GetCronJobRunsDto {
  @IsNumber()
  @IsOptional()
  limit?: number;

  @IsString()
  @IsOptional()
  cursor?: string;

  @IsString()
  @IsOptional()
  status?: string;
}
