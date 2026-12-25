import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import type { PlanViewMode } from '../production-plan.types';

const toOptionalBoolean = ({
  value,
}: {
  value: unknown;
}): boolean | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.toLowerCase() === 'true';
  return Boolean(value);
};

export class QueryProductionPlansDto {
  @ApiPropertyOptional({ enum: ['1m', '3m', 'quarter', '12m'], default: '1m' })
  @IsOptional()
  @IsIn(['1m', '3m', 'quarter', '12m'])
  viewMode?: PlanViewMode;

  @ApiPropertyOptional({ example: 2026 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2200)
  year?: number;

  @ApiPropertyOptional({ example: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month?: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  workshopId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ description: 'Lọc theo nhóm sản phẩm (category)' })
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ enum: ['all', 'green', 'yellow', 'red'] })
  @IsOptional()
  @IsIn(['all', 'green', 'yellow', 'red'])
  healthStatus?: 'all' | 'green' | 'yellow' | 'red';

  @ApiPropertyOptional({
    enum: [
      'all',
      'completed',
      'on_track',
      'at_risk',
      'off_track',
      'not_started',
    ],
  })
  @IsOptional()
  @IsIn(['all', 'completed', 'on_track', 'at_risk', 'off_track', 'not_started'])
  feasibilityStatus?:
    'all' | 'completed' | 'on_track' | 'at_risk' | 'off_track' | 'not_started';
}

export class QueryScopedWorkshopsDto {
  @ApiPropertyOptional({ example: 2026 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2200)
  year?: number;

  @ApiPropertyOptional({ example: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  includeInactive?: boolean;
}

export class QueryEligiblePoProductsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  poId?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  onlyUnallocated?: boolean;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class QueryWorkshopAssignmentsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  workshopId?: string;
}

export class ExportProductionPlansDto extends QueryProductionPlansDto {
  @ApiPropertyOptional({
    enum: ['single_month', 'merged_timeline', 'multi_sheets'],
    default: 'single_month',
  })
  @IsOptional()
  @IsIn(['single_month', 'merged_timeline', 'multi_sheets'])
  format?: 'single_month' | 'merged_timeline' | 'multi_sheets';
}
