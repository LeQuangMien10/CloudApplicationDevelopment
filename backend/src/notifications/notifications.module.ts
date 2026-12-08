import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Notification } from './entities/notification.entity.js';
import { NotificationStreams } from './notification-streams.js';
import {
  loadNotificationsConfig,
  NOTIFICATIONS_CONFIG,
} from './notifications.config.js';
import { NotificationsController } from './notifications.controller.js';
import {
  createListenClient,
  LISTEN_CLIENT_FACTORY,
  NotificationsListener,
} from './notifications.listener.js';
import { NotificationsService } from './notifications.service.js';

/**
 * Phụ trách: TV3 Nhật. Hộp thông báo và thông báo realtime (F13).
 * Chỉ API import module này. Worker không import nên không mở kết nối LISTEN.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Notification])],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationStreams,
    NotificationsListener,
    {
      provide: NOTIFICATIONS_CONFIG,
      useFactory: () => loadNotificationsConfig(),
    },
    { provide: LISTEN_CLIENT_FACTORY, useValue: createListenClient },
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
