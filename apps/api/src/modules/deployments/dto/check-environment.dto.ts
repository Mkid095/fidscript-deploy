import { IsObject, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

/**
 * The pre-flight check's input: the draft values the wizard is holding,
 * not yet saved. The check answers "if these were set, what would the
 * gate say?" so the operator can read the misses before the build names
 * them. Only names and values come in; only names and verdicts go out.
 */
export class CheckEnvironmentDto {
  @ApiPropertyOptional({
    description:
      'Variables the operator is about to set, keyed by name. Treated as the ' +
      'highest-precedence scope (the deployment own) for the check.',
    type: Object,
  })
  @IsObject()
  @IsOptional()
  @Type(() => Object)
  envVars?: Record<string, string>;
}
