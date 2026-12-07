import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { FraudRuleCode } from '../entities/fraud-flag.entity.js';

export class FraudFlagStatsQuery {
  @ApiPropertyOptional({
    default: 30,
    minimum: 1,
    maximum: 365,
    description: 'Tính cảnh báo tạo trong số ngày gần nhất',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  days = 30;
}

export class FraudFlagCounts {
  @ApiProperty() total: number;
  @ApiProperty() open: number;
  @ApiProperty() confirmed: number;
  @ApiProperty() dismissed: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'confirmed / (confirmed + dismissed). null khi chưa xử lý cảnh báo nào',
  })
  precision: number | null;
}

export class FraudRuleStats extends FraudFlagCounts {
  @ApiProperty({ enum: FraudRuleCode }) ruleCode: FraudRuleCode;
}

export class FraudFlagStatsResponse {
  @ApiProperty() days: number;
  @ApiProperty({ description: 'Mốc đầu của khoảng tính' }) since: Date;
  @ApiProperty({ type: FraudFlagCounts }) overall: FraudFlagCounts;
  @ApiProperty({
    type: [FraudRuleStats],
    description:
      'Đủ 5 mã luật, theo thứ tự cố định, luật chưa có cảnh báo thì đếm 0',
  })
  rules: FraudRuleStats[];
}
