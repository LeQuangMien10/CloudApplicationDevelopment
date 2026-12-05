import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsString, Length, ValidateIf } from 'class-validator';
import { FraudFlagStatus } from '../entities/fraud-flag.entity.js';

/** Operator chỉ chuyển cảnh báo open sang một trong hai trạng thái này. */
const REVIEW_STATUSES = [FraudFlagStatus.CONFIRMED, FraudFlagStatus.DISMISSED];

export class ReviewFraudFlagDto {
  @ApiProperty({ enum: REVIEW_STATUSES, example: FraudFlagStatus.CONFIRMED })
  @IsIn(REVIEW_STATUSES, {
    message: 'status chỉ nhận "confirmed" hoặc "dismissed"',
  })
  status: FraudFlagStatus;

  @ApiPropertyOptional({
    maxLength: 500,
    description:
      'Ghi chú của operator. Bắt buộc khi dismissed: bỏ qua cảnh báo cần lý do để kiểm toán',
    example: 'Đã gọi xác minh, khách chuyển tiền mua nhà',
  })
  // Bỏ khoảng trắng hai đầu, để "   " không qua được điều kiện bắt buộc
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @ValidateIf(
    (o: ReviewFraudFlagDto) =>
      o.status === FraudFlagStatus.DISMISSED ||
      (o.note !== undefined && o.note !== null),
  )
  @IsString({ message: 'note phải là chuỗi' })
  @Length(1, 500, { message: 'note phải từ 1 đến 500 ký tự' })
  note?: string;
}
