import { Inject, Injectable, Logger } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { OutboxHandlerRegistry } from './outbox-handler.registry.js';
import {
  OUTBOX_WORKER_CONFIG,
  type OutboxWorkerConfig,
} from './outbox-worker.config.js';
import { OutboxProcessor } from './outbox.processor.js';

/**
 * Phụ trách: TV3 Nhật. Vòng poll của worker (F5).
 *
 * - Lô đầy (còn sự kiện đến hạn) thì poll tiếp ngay, không nghỉ.
 * - Lô chưa đầy (đã hết sự kiện đến hạn) thì nghỉ pollIntervalMs.
 * - processBatch lỗi (ví dụ mất kết nối DB) thì ghi log, nghỉ rồi thử lại. Vòng không bao giờ
 *   dừng vì lỗi, chỉ dừng khi gọi stop().
 */
@Injectable()
export class OutboxPoller {
  private readonly logger = new Logger(OutboxPoller.name);
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;

  constructor(
    private readonly processor: OutboxProcessor,
    private readonly registry: OutboxHandlerRegistry,
    @Inject(OUTBOX_WORKER_CONFIG)
    private readonly config: OutboxWorkerConfig,
  ) {}

  /** Chạy vòng poll ở nền. Gọi sau khi app đã init, để các module kịp đăng ký handler. */
  start(): void {
    if (this.loop) throw new Error('Vòng poll đã chạy');
    this.abort = new AbortController();
    this.loop = this.run(this.abort.signal);
  }

  /**
   * Dừng vòng poll: cắt ngang lúc đang nghỉ, hoặc chờ sự kiện đang xử lý xong.
   * Resolve khi vòng đã dừng hẳn, lúc đó đóng kết nối DB mới an toàn.
   */
  async stop(): Promise<void> {
    this.abort?.abort();
    await this.loop;
    this.abort = null;
    this.loop = null;
  }

  private async run(signal: AbortSignal): Promise<void> {
    const eventTypes = this.registry.eventTypes();
    if (eventTypes.length === 0) {
      this.logger.warn(
        'Chưa có handler nào, sự kiện outbox sẽ giữ nguyên pending',
      );
    }
    this.logger.log(
      `Bắt đầu poll outbox mỗi ${this.config.pollIntervalMs} ms, tối đa ${this.config.batchSize} sự kiện mỗi lần, ` +
        `loại: ${eventTypes.join(', ') || '(không có)'}`,
    );

    while (!signal.aborted) {
      let processed = 0;
      try {
        processed = await this.processor.processBatch(signal);
      } catch (err) {
        this.logger.error(
          `Lỗi khi xử lý outbox, thử lại sau ${this.config.pollIntervalMs} ms: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      if (processed >= this.config.batchSize) continue;
      // Hủy signal thì sleep reject ngay, vòng while thoát ở lần kiểm tra kế tiếp
      await sleep(this.config.pollIntervalMs, undefined, { signal }).catch(
        () => undefined,
      );
    }
    this.logger.log('Đã dừng vòng poll outbox');
  }
}
