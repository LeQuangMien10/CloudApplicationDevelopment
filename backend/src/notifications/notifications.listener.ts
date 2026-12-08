import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import pg from 'pg';
import type { DataSourceOptions } from 'typeorm';
import { buildDataSourceOptions } from '../database/typeorm.config.js';
import { computeBackoffMs } from '../worker/backoff.js';
import {
  isChannelMessage,
  NOTIFICATIONS_CHANNEL,
} from './notification-events.js';
import { NotificationStreams } from './notification-streams.js';
import {
  NOTIFICATIONS_CONFIG,
  type NotificationsConfig,
} from './notifications.config.js';

/** Token inject hàm tạo kết nối LISTEN. Unit test thay bằng client giả. */
export const LISTEN_CLIENT_FACTORY = 'LISTEN_CLIENT_FACTORY';
export type ListenClientFactory = () => pg.Client;

/** application_name của kết nối LISTEN, để nhận ra trong pg_stat_activity. */
export const LISTEN_APPLICATION_NAME = `banking-notifications:${process.pid}`;

/** Kết nối pg riêng bằng user của app (bank_app), cùng thông số với TypeORM. */
export function createListenClient(): pg.Client {
  const { host, port, username, password, database, ssl } =
    buildDataSourceOptions() as Extract<DataSourceOptions, { type: 'postgres' }>;
  return new pg.Client({
    host,
    port,
    user: username,
    password: password as string,
    database,
    ssl: ssl as pg.ClientConfig['ssl'],
    application_name: LISTEN_APPLICATION_NAME,
  });
}

const noop = () => undefined;

/**
 * Phụ trách: TV3 Nhật. Nghe kênh NOTIFY `notifications` và chuyển sự kiện tới các stream (F13,
 * ADR 009).
 *
 * - Một kết nối pg riêng cho cả process, ngoài pool của TypeORM: LISTEN cần giữ một kết nối cố
 *   định, kết nối trong pool có thể bị trả lại và mất LISTEN.
 * - Không chặn khởi động: DB chưa sẵn sàng thì API vẫn chạy, listener tự thử lại.
 * - Mất kết nối thì kết nối lại có backoff (1 giây gấp đôi, tối đa 30 giây, mặc định). NOTIFY
 *   gửi trong lúc mất kết nối không được PostgreSQL giữ lại, nên khi LISTEN lại được thì gửi
 *   `resync` để client tự tải lại dữ liệu.
 */
@Injectable()
export class NotificationsListener
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationsListener.name);
  /** Kết nối hiện tại. Sự kiện của kết nối cũ (đã bị thay) thì bỏ qua. */
  private client: pg.Client | null = null;
  private listening = false;
  /** Số lần kết nối lỗi liên tiếp, để tính backoff */
  private failures = 0;
  /** Đã có lúc không LISTEN được: lần LISTEN thành công tới phải gửi resync */
  private missedEvents = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly streams: NotificationStreams,
    @Inject(NOTIFICATIONS_CONFIG)
    private readonly config: NotificationsConfig,
    @Inject(LISTEN_CLIENT_FACTORY)
    private readonly createClient: ListenClientFactory,
  ) {}

  onApplicationBootstrap(): void {
    void this.connect();
  }

  /** Đang LISTEN được hay không, cho health check và e2e. */
  isListening(): boolean {
    return this.listening;
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const client = this.client;
    this.client = null;
    this.listening = false;
    if (client) await this.discard(client);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const client = this.createClient();
    this.client = client;
    client.on('notification', (msg) => this.handle(msg));
    client.on('error', (err) => this.onLost(client, err));
    client.on('end', () => this.onLost(client));

    try {
      await client.connect();
      await client.query(`LISTEN ${NOTIFICATIONS_CHANNEL}`);
    } catch (err) {
      this.onLost(client, err);
      return;
    }
    // App tắt trong lúc đang kết nối, hoặc kết nối đã lỗi: kết nối đã được bỏ ở nơi khác
    if (this.client !== client) return;

    this.listening = true;
    this.failures = 0;
    this.logger.log(`Đang nghe kênh ${NOTIFICATIONS_CHANNEL}`);
    if (this.missedEvents) {
      this.missedEvents = false;
      this.logger.warn(
        `Đã LISTEN lại, gửi resync tới ${this.streams.count()} stream`,
      );
      this.streams.resyncAll();
    }
  }

  private onLost(client: pg.Client, err?: unknown): void {
    // Một lần mất kết nối có thể phát cả error lẫn end, chỉ xử lý một lần
    if (client !== this.client) return;
    this.client = null;
    this.listening = false;
    void this.discard(client);
    if (this.stopped) return;

    this.missedEvents = true;
    this.failures += 1;
    const delay = computeBackoffMs(
      this.failures,
      this.config.reconnectBaseMs,
      this.config.reconnectMaxMs,
    );
    this.logger.warn(
      `Mất kết nối LISTEN (${err instanceof Error ? err.message : 'kết nối đã đóng'}), thử lại sau ${delay} ms`,
    );
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }

  private handle(msg: pg.Notification): void {
    if (msg.channel !== NOTIFICATIONS_CHANNEL || !msg.payload) return;
    let message: unknown;
    try {
      message = JSON.parse(msg.payload);
    } catch {
      message = undefined;
    }
    if (!isChannelMessage(message)) {
      this.logger.warn(`Bỏ qua payload sai định dạng trên kênh ${msg.channel}`);
      return;
    }
    this.streams.dispatch(message);
  }

  /** Bỏ một kết nối: gỡ listener, nuốt lỗi khi đóng để không thành unhandled error. */
  private async discard(client: pg.Client): Promise<void> {
    client.removeAllListeners();
    client.on('error', noop);
    await client.end().catch(noop);
  }
}
