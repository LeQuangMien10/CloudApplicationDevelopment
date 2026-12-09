import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';
import { DataSource } from 'typeorm';

/**
 * Bucket của histogram độ trễ (giây). Có sẵn mốc 0,2 và 0,3 vì SLO là p95 đọc dưới 200 ms,
 * chuyển tiền dưới 300 ms (docs/srs, docs/phase-cloud/slo.md).
 */
export const HTTP_DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2.5, 5,
];

/**
 * Phụ trách: TV5 Hiếu. Metrics cho Prometheus (docs/phase-cloud/slo.md), đọc ở GET /api/metrics.
 *
 * - Registry riêng, không dùng registry mặc định của prom-client: mỗi app trong e2e tạo một
 *   service mới, dùng chung registry mặc định sẽ lỗi đăng ký trùng tên metric.
 * - Độ trễ, lưu lượng, lỗi: histogram `http_request_duration_seconds` do HttpMetricsMiddleware ghi.
 * - Mức tải: metrics mặc định của Node (CPU, RAM, event loop lag) và tồn đọng outbox. Outbox do
 *   worker xử lý, worker không có HTTP, nên backend đọc bảng outbox_events lúc Prometheus lấy số.
 */
@Injectable()
export class MetricsService {
  private readonly logger = new Logger(MetricsService.name);
  readonly registry = new Registry();

  readonly httpDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Thời gian xử lý request HTTP, theo method, route (mẫu đường dẫn) và mã trạng thái',
    labelNames: ['method', 'route', 'status_code'] as const,
    buckets: HTTP_DURATION_BUCKETS,
    registers: [this.registry],
  });

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {
    collectDefaultMetrics({ register: this.registry });
    this.registerOutboxGauges();
  }

  metrics(): Promise<string> {
    return this.registry.metrics();
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  private registerOutboxGauges() {
    const dataSource = this.dataSource;
    const logger = this.logger;
    let lastError = 0;

    // Một truy vấn cho cả hai gauge. Prometheus lấy số mỗi 15 giây, truy vấn dùng index
    // idx_outbox_events_pending nên rẻ.
    let pending: Promise<
      { status: string; count: number; oldest: number }[]
    > | null = null;
    const load = () => {
      pending ??= dataSource
        .query<{ status: string; count: number; oldest: number }[]>(
          `SELECT status,
                  count(*)::int AS count,
                  coalesce(extract(epoch FROM now() - min(created_at)), 0)::float AS oldest
             FROM outbox_events
            WHERE status IN ('pending', 'failed')
            GROUP BY status`,
        )
        .catch((err: unknown) => {
          // Không làm hỏng cả trang metrics khi DB lỗi; ghi log tối đa mỗi phút một lần
          if (Date.now() - lastError > 60_000) {
            lastError = Date.now();
            logger.warn(`Không đọc được outbox_events: ${String(err)}`);
          }
          return [];
        })
        .finally(() => {
          setTimeout(() => (pending = null), 0);
        });
      return pending;
    };

    new Gauge({
      name: 'banking_outbox_events',
      help: 'Số sự kiện outbox chưa xử lý xong, theo trạng thái (pending, failed)',
      labelNames: ['status'] as const,
      registers: [this.registry],
      async collect() {
        const rows = await load();
        for (const status of ['pending', 'failed']) {
          const row = rows.find((r) => r.status === status);
          this.set({ status }, row ? Number(row.count) : 0);
        }
      },
    });

    new Gauge({
      name: 'banking_outbox_oldest_pending_seconds',
      help: 'Tuổi (giây) của sự kiện pending cũ nhất, 0 khi không tồn đọng. Tăng đều là worker không chạy',
      registers: [this.registry],
      async collect() {
        const row = (await load()).find((r) => r.status === 'pending');
        this.set(row ? Number(row.oldest) : 0);
      },
    });
  }
}
