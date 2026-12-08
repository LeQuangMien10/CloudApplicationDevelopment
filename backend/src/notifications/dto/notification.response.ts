import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { NotificationType } from '../entities/notification.entity.js';

/** Nội dung hiển thị, xem NotificationData. Không có số dư, email, SĐT của bên kia. */
export class NotificationDataResponse {
  @ApiProperty() accountId: string;
  @ApiProperty({ example: '500000.00' }) amount: string;
  @ApiProperty({
    example: '10500000.00',
    description: 'Số dư của chính tài khoản nhận sau giao dịch',
  })
  balanceAfter: string;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiPropertyOptional({ description: 'Chỉ có ở TRANSFER_RECEIVED' })
  counterpartyName?: string;
  @ApiPropertyOptional({
    example: '100000000001',
    description: 'Chỉ có ở TRANSFER_RECEIVED',
  })
  counterpartyAccountNumber?: string;
}

/** Một thông báo, cùng dạng sự kiện `notification` của stream. Dạng response xem docs/api.md. */
export class NotificationResponse {
  @ApiProperty() id: string;
  @ApiProperty({ enum: NotificationType }) type: NotificationType;
  @ApiProperty() transactionId: string;
  @ApiProperty({ type: Date, nullable: true, description: 'null khi chưa đọc' })
  readAt: Date | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty({ type: NotificationDataResponse })
  data: NotificationDataResponse;
}

export class NotificationPageResponse {
  @ApiProperty({ type: [NotificationResponse] })
  notifications: NotificationResponse[];
  @ApiProperty({ description: 'Tổng số theo bộ lọc unreadOnly' })
  total: number;
  @ApiProperty({
    description: 'Tổng số chưa đọc, không phụ thuộc trang và bộ lọc',
  })
  unreadCount: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}

export class ReadAllNotificationsResponse {
  @ApiProperty({ description: 'Số thông báo vừa chuyển sang đã đọc' })
  updated: number;
}
