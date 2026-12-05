import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { UserRole } from '../users/entities/user.entity.js';
import { FraudFlagPageResponse } from './dto/fraud-flag.response.js';
import { ListFraudFlagsQuery } from './dto/list-fraud-flags.query.js';
import { FraudFlagsService } from './fraud-flags.service.js';

/**
 * Phụ trách: TV3 Nhật. Cảnh báo bất thường do worker gắn cờ (F6).
 * @Roles() khai báo ở từng method vì GET nhận cả Auditor (chỉ xem), xử lý cảnh báo thì không.
 */
@ApiTags('operator')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('operator/fraud-flags')
export class OperatorFraudFlagsController {
  constructor(private readonly fraudFlagsService: FraudFlagsService) {}

  @Get()
  @Roles(UserRole.OPERATOR, UserRole.AUDITOR, UserRole.ADMIN)
  @ApiOperation({
    summary: 'Danh sách cảnh báo bất thường, mới nhất trước, lọc theo status',
  })
  @ApiResponse({ status: 200, type: FraudFlagPageResponse })
  @ApiResponse({ status: 400, description: 'VALIDATION_ERROR' })
  @ApiResponse({ status: 403, description: 'FORBIDDEN' })
  list(@Query() query: ListFraudFlagsQuery): Promise<FraudFlagPageResponse> {
    return this.fraudFlagsService.findPaginated(query);
  }
}
