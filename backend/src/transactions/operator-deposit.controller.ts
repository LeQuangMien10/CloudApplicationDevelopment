import {
  Body,
  Controller,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { UserRole } from '../users/entities/user.entity.js';
import type { RequestUser } from '../auth/jwt.strategy.js';
import { OperatorDepositDto } from './dto/operator-deposit.dto.js';
import { DepositService, type DepositResult } from './deposit.service.js';

/** Phụ trách: TV2 Châu Anh — nạp tiền mô phỏng cho Operator (thuộc module
 * transactions vì ghi sổ cái qua LedgerPostingService của TV3, nhờ Nhật review). */
@ApiTags('operator')
@ApiBearerAuth()
@Controller('operator/accounts')
export class OperatorDepositController {
  constructor(private readonly depositService: DepositService) {}

  @Post(':id/deposit')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OPERATOR, UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Nạp tiền mô phỏng từ tài khoản quỹ vào tài khoản khách, bắt buộc Idempotency-Key',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUID do client sinh khi mở form, giữ nguyên khi gửi lại',
  })
  @ApiResponse({ status: 201, description: 'COMPLETED, trả số dư mới' })
  @ApiResponse({
    status: 400,
    description:
      'IDEMPOTENCY_KEY_REQUIRED; VALIDATION_ERROR (sai body hoặc key dài quá 64 ký tự)',
  })
  @ApiResponse({ status: 404, description: 'TARGET_ACCOUNT_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description: 'IDEMPOTENCY_CONFLICT: cùng key nhưng khác nội dung',
  })
  @ApiResponse({
    status: 422,
    description:
      'CANNOT_MODIFY_SYSTEM_ACCOUNT; TARGET_ACCOUNT_NOT_ACTIVE; gửi lại lỗi 422 đã lưu từ lần trước',
  })
  deposit(
    @CurrentUser() operator: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: OperatorDepositDto,
  ): Promise<DepositResult> {
    return this.depositService.deposit(operator, id, idempotencyKey, dto);
  }
}
