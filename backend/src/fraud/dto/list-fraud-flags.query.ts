import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { FraudFlagStatus } from '../entities/fraud-flag.entity.js';

/** Thứ tự danh sách cảnh báo. */
export enum FraudFlagSort {
  /** Mới nhất trước (mặc định) */
  NEWEST = 'newest',
  /** Điểm rủi ro cao trước, cùng điểm thì mới nhất trước: hàng đợi xử lý của Operator */
  SCORE = 'score',
}

export class ListFraudFlagsQuery {
  @ApiPropertyOptional({
    enum: FraudFlagStatus,
    description: 'Bỏ trống thì lấy mọi trạng thái',
  })
  @IsOptional()
  @IsEnum(FraudFlagStatus)
  status?: FraudFlagStatus;

  @ApiPropertyOptional({ enum: FraudFlagSort, default: FraudFlagSort.NEWEST })
  @IsOptional()
  @IsEnum(FraudFlagSort)
  sort: FraudFlagSort = FraudFlagSort.NEWEST;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}
