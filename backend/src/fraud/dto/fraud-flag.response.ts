import { ApiProperty } from '@nestjs/swagger';
import {
  FraudFlagStatus,
  FraudRuleCode,
} from '../entities/fraud-flag.entity.js';

export class FraudFlagAccountResponse {
  /** Dùng để gọi PATCH /api/operator/accounts/:id/status khi cần khóa tài khoản */
  @ApiProperty() id: string;
  @ApiProperty({ example: '100000000001' }) accountNumber: string;
}

export class FraudFlagTransactionResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: '25000000.00' }) amount: string;
  @ApiProperty() createdAt: Date;
  @ApiProperty({ type: FraudFlagAccountResponse })
  from: FraudFlagAccountResponse;
  @ApiProperty({ type: FraudFlagAccountResponse })
  to: FraudFlagAccountResponse;
}

export class FraudFlagReviewerResponse {
  @ApiProperty() id: string;
  @ApiProperty() fullName: string;
}

/**
 * Cảnh báo trả cho operator, auditor, admin. Chỉ chọn đúng trường cần: không có số dư,
 * email, tên chủ tài khoản. Dạng response xem docs/api.md.
 */
export class FraudFlagResponse {
  @ApiProperty() id: string;
  @ApiProperty({ enum: FraudRuleCode }) ruleCode: FraudRuleCode;
  @ApiProperty({ minimum: 0, maximum: 100 }) score: number;
  @ApiProperty({ enum: FraudFlagStatus }) status: FraudFlagStatus;
  @ApiProperty() createdAt: Date;
  @ApiProperty({ type: FraudFlagTransactionResponse })
  transaction: FraudFlagTransactionResponse;
  @ApiProperty({
    type: FraudFlagReviewerResponse,
    nullable: true,
    description: 'null khi còn open',
  })
  reviewedBy: FraudFlagReviewerResponse | null;
  @ApiProperty({ type: Date, nullable: true }) reviewedAt: Date | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
}

export class FraudFlagPageResponse {
  @ApiProperty({ type: [FraudFlagResponse] }) items: FraudFlagResponse[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}
