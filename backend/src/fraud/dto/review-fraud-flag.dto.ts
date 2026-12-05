import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  Validate,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { FraudFlagStatus } from '../entities/fraud-flag.entity.js';

/** Operator chỉ chuyển cảnh báo open sang một trong hai trạng thái này. */
const REVIEW_STATUSES = [FraudFlagStatus.CONFIRMED, FraudFlagStatus.DISMISSED];

const NOTE_MAX_LENGTH = 500;

/**
 * Kiểm tra note bằng một validator để mỗi trường hợp chỉ trả đúng một câu lỗi, theo thứ tự:
 * thiếu (chỉ bắt buộc khi dismissed), sai kiểu, quá dài. Tách thành nhiều decorator thì
 * thiếu note cũng nhận cả "phải là chuỗi" lẫn "phải từ 1 đến 500 ký tự".
 */
@ValidatorConstraint({ name: 'reviewNote' })
class ReviewNoteConstraint implements ValidatorConstraintInterface {
  validate(note: unknown, args: ValidationArguments): boolean {
    if (note === undefined) {
      return (
        (args.object as ReviewFraudFlagDto).status !== FraudFlagStatus.DISMISSED
      );
    }
    return typeof note === 'string' && note.length <= NOTE_MAX_LENGTH;
  }

  defaultMessage(args: ValidationArguments): string {
    if (args.value === undefined) return 'note bắt buộc khi bỏ qua cảnh báo';
    if (typeof args.value !== 'string') return 'note phải là chuỗi';
    return `note tối đa ${NOTE_MAX_LENGTH} ký tự`;
  }
}

export class ReviewFraudFlagDto {
  @ApiProperty({ enum: REVIEW_STATUSES, example: FraudFlagStatus.CONFIRMED })
  @IsIn(REVIEW_STATUSES, {
    message: 'status chỉ nhận "confirmed" hoặc "dismissed"',
  })
  status: FraudFlagStatus;

  @ApiPropertyOptional({
    maxLength: NOTE_MAX_LENGTH,
    description:
      'Ghi chú của operator. Bắt buộc khi dismissed: bỏ qua cảnh báo cần lý do để kiểm toán. ' +
      'Rỗng hoặc chỉ có khoảng trắng coi như không gửi',
    example: 'Đã gọi xác minh, khách chuyển tiền mua nhà',
  })
  // Bỏ khoảng trắng hai đầu. Rỗng sau khi cắt, hoặc null, coi như không gửi: form để trống ô
  // ghi chú vẫn xác nhận được, còn bỏ qua thì vẫn bị chặn vì thiếu note.
  @Transform(({ value }: { value: unknown }) => {
    if (value === null) return undefined;
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  })
  @Validate(ReviewNoteConstraint)
  note?: string;
}
