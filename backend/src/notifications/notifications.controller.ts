import {
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  type MessageEvent,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Sse,
  UseGuards,
} from '@nestjs/common';
import {
  interval,
  map,
  merge,
  NEVER,
  type Observable,
  takeUntil,
  timer,
} from 'rxjs';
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
import { NotificationStreams } from './notification-streams.js';
import {
  NOTIFICATIONS_CONFIG,
  type NotificationsConfig,
} from './notifications.config.js';
import { NotificationsService } from './notifications.service.js';
import { bearerTokenExpiresAt } from './token-expiry.js';

/**
 * Phụ trách: TV3 Nhật. Hộp thông báo của chính user đang đăng nhập (F13).
 * Không có @Roles: mọi vai trò chỉ thấy thông báo của mình, staff không có tài khoản nên rỗng.
 */
@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly streams: NotificationStreams,
    @Inject(NOTIFICATIONS_CONFIG)
    private readonly config: NotificationsConfig,
  ) {}

  /**
   * Server-Sent Events: thông báo mới, số dư mới, resync (ADR 009, docs/api.md).
   * - Token gửi bằng header như mọi API khác, không qua query string.
   * - Lỗi xảy ra trước khi stream bắt đầu (401, 429) trả JSON như request thường.
   * - Heartbeat `: ping` giữ kết nối qua proxy. Nest tự đặt X-Accel-Buffering: no.
   * - Đóng khi token tới exp: JwtAuthGuard chỉ kiểm tra lúc mở, nên user bị khóa không nhận
   *   tiếp sự kiện quá hạn của token. Client mở lại bằng token hiện tại.
   */
  @Sse('stream')
  @ApiOperation({
    summary:
      'Stream SSE: sự kiện notification, balance, resync. Đóng khi token hết hạn',
  })
  @ApiResponse({ status: 200, description: 'text/event-stream' })
  @ApiResponse({
    status: 429,
    description: 'TOO_MANY_STREAMS: đã mở đủ số stream cho phép',
  })
  stream(
    @CurrentUser() user: RequestUser,
    @Headers('authorization') authorization: string | undefined,
  ): Observable<MessageEvent> {
    const events$ = this.streams.open(user.id).pipe(
      map((e): MessageEvent => ({ type: e.event, data: e.data })),
    );
    const heartbeat$ = interval(this.config.heartbeatMs).pipe(
      map((): MessageEvent => ({ data: undefined, comment: 'ping' })),
    );
    const expiresAt = bearerTokenExpiresAt(authorization);
    const expired$ =
      expiresAt === null ? NEVER : timer(Math.max(0, expiresAt - Date.now()));
    return merge(events$, heartbeat$).pipe(takeUntil(expired$));
  }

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
