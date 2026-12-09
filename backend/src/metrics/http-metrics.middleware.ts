import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { MetricsService } from './metrics.service.js';

/** Đường dẫn của chính endpoint metrics, không đo để không làm nhiễu số liệu. */
export const METRICS_PATH = '/api/metrics';

/**
 * Nhãn route theo mẫu đã khai báo (ví dụ `/api/transactions/:id`), không dùng URL thật.
 * Dùng URL thật thì mỗi id là một chuỗi thời gian mới, Prometheus phình bộ nhớ không giới hạn.
 * Request không khớp route nào (404) gom chung vào `unmatched`.
 */
export function routeLabel(req: Pick<Request, 'baseUrl' | 'route'>): string {
  const path = (req.route as { path?: unknown } | undefined)?.path;
  return typeof path === 'string' ? `${req.baseUrl ?? ''}${path}` : 'unmatched';
}

/** Ghi thời gian xử lý mỗi request vào histogram khi response gửi xong. */
@Injectable()
export class HttpMetricsMiddleware implements NestMiddleware {
  constructor(private readonly metrics: MetricsService) {}

  use(req: Request, res: Response, next: NextFunction) {
    if (req.originalUrl.split('?')[0] === METRICS_PATH) return next();

    const end = this.metrics.httpDuration.startTimer();
    res.once('finish', () => {
      end({
        method: req.method,
        route: routeLabel(req),
        status_code: String(res.statusCode),
      });
    });
    next();
  }
}
