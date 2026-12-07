import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import type { RequestUser } from '../auth/jwt.strategy.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { UserRole } from '../users/entities/user.entity.js';
import {
  FraudFlagPageResponse,
  FraudFlagResponse,
} from './dto/fraud-flag.response.js';
import {
  FraudFlagStatsQuery,
  FraudFlagStatsResponse,
} from './dto/fraud-flag-stats.js';
import { ListFraudFlagsQuery } from './dto/list-fraud-flags.query.js';
import { ReviewFraudFlagDto } from './dto/review-fraud-flag.dto.js';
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
    summary:
      'Danh sách cảnh báo bất thường, lọc theo status, sort=newest (mặc định) hoặc score',
  })
  @ApiResponse({ status: 200, type: FraudFlagPageResponse })
  @ApiResponse({ status: 400, description: 'VALIDATION_ERROR' })
  @ApiResponse({ status: 403, description: 'FORBIDDEN' })
  list(@Query() query: ListFraudFlagsQuery): Promise<FraudFlagPageResponse> {
    return this.fraudFlagsService.findPaginated(query);
  }

  @Get('stats')
  @Roles(UserRole.OPERATOR, UserRole.AUDITOR, UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Số cảnh báo và precision thực tế theo từng luật, từ kết quả Operator xử lý',
  })
  @ApiResponse({ status: 200, type: FraudFlagStatsResponse })
  @ApiResponse({ status: 400, description: 'VALIDATION_ERROR' })
  @ApiResponse({ status: 403, description: 'FORBIDDEN' })
  stats(@Query() query: FraudFlagStatsQuery): Promise<FraudFlagStatsResponse> {
    return this.fraudFlagsService.stats(query.days);
  }

  @Patch(':id')
  @Roles(UserRole.OPERATOR, UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Xử lý cảnh báo: open sang confirmed hoặc dismissed, note bắt buộc khi dismissed',
  })
  @ApiResponse({ status: 200, type: FraudFlagResponse })
  @ApiResponse({ status: 400, description: 'VALIDATION_ERROR' })
  @ApiResponse({ status: 403, description: 'FORBIDDEN' })
  @ApiResponse({ status: 404, description: 'FRAUD_FLAG_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'FRAUD_FLAG_ALREADY_REVIEWED - cảnh báo không còn open, details.status là trạng thái hiện tại',
  })
  review(
    @CurrentUser() operator: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewFraudFlagDto,
  ): Promise<FraudFlagResponse> {
    return this.fraudFlagsService.review(id, dto, operator);
  }
}
