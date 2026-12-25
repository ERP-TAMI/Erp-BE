import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { DistributionMode } from '../production-plan.types';

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class PlanDayInputDto {
  @ApiProperty({ example: '2026-04-06' })
  @IsString()
  @Matches(ISO_DATE_PATTERN, {
    message: 'planDate phải đúng định dạng YYYY-MM-DD.',
  })
  planDate: string;

  @ApiProperty({ example: 35, minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  plannedQuantity: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isManualOverride?: boolean;
}

export class CreateProductionPlanDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  workshopId: string;

  @ApiProperty({ example: 2026 })
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2200)
  planYear: number;

  @ApiProperty({ example: 4 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  planMonth: number;

  @ApiProperty({ example: 400, minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  plannedQuantity: number;

  @ApiPropertyOptional({ example: '2026-04-06', nullable: true })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, {
    message: 'startDate phải đúng định dạng YYYY-MM-DD.',
  })
  startDate?: string | null;

  @ApiPropertyOptional({ example: '2026-04-20', nullable: true })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, {
    message: 'endDate phải đúng định dạng YYYY-MM-DD.',
  })
  endDate?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  @ApiPropertyOptional({ enum: ['EVEN', 'MAX_CAPACITY', 'RAMP_UP'] })
  @IsOptional()
  @IsIn(['EVEN', 'MAX_CAPACITY', 'RAMP_UP'])
  distributionMode?: DistributionMode;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  dailyCapacityLimit?: number;

  @ApiPropertyOptional({ type: [PlanDayInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(31)
  @ValidateNested({ each: true })
  @Type(() => PlanDayInputDto)
  days?: PlanDayInputDto[];
}

export class BatchMonthPlanDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  planId?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rowVersion?: number;

  @ApiProperty({ example: 2026 })
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2200)
  planYear: number;

  @ApiProperty({ example: 4 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  planMonth: number;

  @ApiProperty({ example: 400, minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  plannedQuantity: number;

  @ApiPropertyOptional({ example: '2026-04-06', nullable: true })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  startDate?: string | null;

  @ApiPropertyOptional({ example: '2026-04-30', nullable: true })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  endDate?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  @ApiPropertyOptional({ enum: ['EVEN', 'MAX_CAPACITY', 'RAMP_UP'] })
  @IsOptional()
  @IsIn(['EVEN', 'MAX_CAPACITY', 'RAMP_UP'])
  distributionMode?: DistributionMode;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  dailyCapacityLimit?: number;

  @ApiPropertyOptional({ type: [PlanDayInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(31)
  @ValidateNested({ each: true })
  @Type(() => PlanDayInputDto)
  days?: PlanDayInputDto[];
}

export class BatchProductionPlansDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  workshopId: string;

  @ApiProperty({ type: [BatchMonthPlanDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => BatchMonthPlanDto)
  months: BatchMonthPlanDto[];
}

export class UpdateProductionPlanDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rowVersion?: number;

  @ApiPropertyOptional({ example: 420, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  plannedQuantity?: number;

  @ApiPropertyOptional({ example: '2026-04-06', nullable: true })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  startDate?: string | null;

  @ApiPropertyOptional({ example: '2026-04-22', nullable: true })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  endDate?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  @ApiPropertyOptional({ type: [PlanDayInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(31)
  @ValidateNested({ each: true })
  @Type(() => PlanDayInputDto)
  days?: PlanDayInputDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ToggleActualUnlockDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  unlocked: boolean;

  @ApiPropertyOptional({
    example: 24,
    minimum: 1,
    maximum: 168,
    description: 'Số giờ mở khóa cho NVKH chấm bù (mặc định 24 giờ)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  hours?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class UpdatePlanDaysDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rowVersion?: number;

  @ApiPropertyOptional({ type: [PlanDayInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(31)
  @ValidateNested({ each: true })
  @Type(() => PlanDayInputDto)
  updates?: PlanDayInputDto[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @Matches(ISO_DATE_PATTERN, { each: true })
  unlockDates?: string[];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  unlockAll?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ActualEntryInputDto {
  @ApiProperty({ example: '2026-04-12' })
  @IsString()
  @Matches(ISO_DATE_PATTERN, {
    message: 'planDate phải đúng định dạng YYYY-MM-DD.',
  })
  planDate: string;

  @ApiProperty({ example: 42, minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  actualQuantity: number;
}

export class UpdatePlanActualsDto {
  @ApiProperty({ type: [ActualEntryInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(31)
  @ValidateNested({ each: true })
  @Type(() => ActualEntryInputDto)
  entries: ActualEntryInputDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateWorkshopAssignmentsDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsUUID('4', { each: true })
  workshopIds: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
