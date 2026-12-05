import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { AMOUNT_REGEX } from '../../common/money.js';

export class OperatorDepositDto {
  @ApiProperty({
    example: '500000.00',
    description: 'Chuỗi số dương, tối đa 2 chữ số thập phân',
  })
  @IsString()
  @Matches(AMOUNT_REGEX, {
    message: 'amount phải lớn hơn 0 và tối đa 2 chữ số thập phân',
  })
  amount: string;

  @ApiPropertyOptional({ example: 'Nạp tiền mô phỏng' })
  @IsOptional()
  @IsString()
  @MaxLength(140)
  content?: string;
}
