import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { DistributionMode, ForecastMode } from '../production-plan.types';

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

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

export class RecalculatePlanDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rowVersion?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  overrideLockedDays?: boolean;
}

export class ForecastScenarioDto {
  @ApiPropertyOptional({ example: 'Kịch bản A' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  label?: string;

  @ApiProperty({
    enum: [
      'BY_DAILY_RATE',
      'BY_END_DATE',
      'BY_WORKERS',
      'BY_OVERTIME',
      'BY_AVERAGE_ACTUAL',
    ],
  })
  @IsIn([
    'BY_DAILY_RATE',
    'BY_END_DATE',
    'BY_WORKERS',
    'BY_OVERTIME',
    'BY_AVERAGE_ACTUAL',
  ])
  mode: ForecastMode;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  dailyRate?: number;

  @ApiPropertyOptional({ example: '2026-04-25' })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  targetEndDate?: string;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  workerCount?: number;

  @ApiPropertyOptional({ minimum: 0.1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  outputPerWorkerPerDay?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  baseDailyRate?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  overtimeHoursPerDay?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  hourlyOutput?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  includeSundays?: boolean;

  @ApiPropertyOptional({ example: '2026-04-13' })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  startDate?: string;
}

export class ForecastPlanDto {
  @ApiProperty({ type: [ForecastScenarioDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2)
  @ValidateNested({ each: true })
  @Type(() => ForecastScenarioDto)
  scenarios: ForecastScenarioDto[];
}

export class RedistributePlanDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rowVersion?: number;

  @ApiProperty({ example: 40, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  dailyTarget: number;

  @ApiPropertyOptional({ example: '2026-04-13' })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  startDate?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  includeSundays?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  allowSpillover?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  overrideLockedDays?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  cleanupEmptySpilloverMonths?: boolean;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  targetRemainingQty?: number;
}

export class TransferWorkshopDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rowVersion?: number;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  targetWorkshopId: string;

  @ApiProperty({ example: 220, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  transferQuantity: number;

  @ApiPropertyOptional({ example: 2026 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2200)
  targetYear?: number;

  @ApiPropertyOptional({ example: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  targetMonth?: number;

  @ApiPropertyOptional({ example: '2026-04-13' })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  targetStartDate?: string;

  @ApiPropertyOptional({ example: '2026-04-20' })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  targetEndDate?: string;

  @ApiPropertyOptional({
    enum: ['EVEN', 'MAX_CAPACITY', 'RAMP_UP'],
    default: 'EVEN',
  })
  @IsOptional()
  @IsIn(['EVEN', 'MAX_CAPACITY', 'RAMP_UP'])
  distributionMode?: DistributionMode;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ImportProductionPlansDto {
  @ApiPropertyOptional({ enum: ['PATCH', 'REPLACE_MONTH'], default: 'PATCH' })
  @IsOptional()
  @IsIn(['PATCH', 'REPLACE_MONTH'])
  mode?: 'PATCH' | 'REPLACE_MONTH';

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  confirmOverwriteActuals?: boolean;
}
