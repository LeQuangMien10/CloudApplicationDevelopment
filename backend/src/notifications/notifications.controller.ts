import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { ListNotificationsQuery } from './dto/list-notifications.query.js';
import {
  NotificationPageResponse,
  NotificationResponse,
  ReadAllNotificationsResponse,
} from './dto/notification.response.js';
import { NotificationsService } from './notifications.service.js';

/**
 * Phụ trách: TV3 Nhật. Hộp thông báo của chính user đang đăng nhập (F13).
 * Không có @Roles: mọi vai trò chỉ thấy thông báo của mình, staff không có tài khoản nên rỗng.
 */
@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Hộp thông báo của tôi, mới nhất trước, kèm unreadCount. unreadOnly=true chỉ lấy chưa đọc',
  })
  @ApiResponse({ status: 200, type: NotificationPageResponse })
  @ApiResponse({ status: 400, description: 'VALIDATION_ERROR' })
  list(
    @CurrentUser() user: RequestUser,
    @Query() query: ListNotificationsQuery,
  ): Promise<NotificationPageResponse> {
    return this.notificationsService.list(user.id, query);
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đánh dấu mọi thông báo của tôi là đã đọc' })
  @ApiResponse({ status: 200, type: ReadAllNotificationsResponse })
  markAllRead(
    @CurrentUser() user: RequestUser,
  ): Promise<ReadAllNotificationsResponse> {
    return this.notificationsService.markAllRead(user.id);
  }

  @Patch(':id/read')
  @ApiOperation({
    summary: 'Đánh dấu một thông báo đã đọc. Đã đọc thì giữ nguyên readAt cũ',
  })
  @ApiResponse({ status: 200, type: NotificationResponse })
  @ApiResponse({ status: 400, description: 'VALIDATION_ERROR (id sai)' })
  @ApiResponse({
    status: 404,
    description: 'NOTIFICATION_NOT_FOUND: không tồn tại hoặc của người khác',
  })
  markRead(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<NotificationResponse> {
    return this.notificationsService.markRead(user.id, id);
  }
}
