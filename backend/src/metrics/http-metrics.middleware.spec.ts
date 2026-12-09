import { EventEmitter } from 'node:events';
import type { NextFunction, Request, Response } from 'express';
import { Histogram, Registry } from 'prom-client';
import {
  HttpMetricsMiddleware,
  routeLabel,
} from './http-metrics.middleware.js';
import { HTTP_DURATION_BUCKETS, MetricsService } from './metrics.service.js';

describe('routeLabel', () => {
  it('dùng mẫu route, không dùng URL thật', () => {
    expect(
      routeLabel({
        baseUrl: '',
        route: { path: '/api/transactions/:id' },
      } as never),
    ).toBe('/api/transactions/:id');
  });

  it('request không khớp route nào gom vào unmatched', () => {
    expect(routeLabel({ baseUrl: '', route: undefined } as never)).toBe(
      'unmatched',
    );
  });
});

describe('HttpMetricsMiddleware', () => {
  function setup() {
    const registry = new Registry();
    const httpDuration = new Histogram({
      name: 'http_request_duration_seconds',
      help: 'test',
      labelNames: ['method', 'route', 'status_code'] as const,
      buckets: HTTP_DURATION_BUCKETS,
      registers: [registry],
    });
    const middleware = new HttpMetricsMiddleware({
      httpDuration,
    } as unknown as MetricsService);
    return { registry, middleware };
  }

  function fakeRequest(url: string, routePath?: string) {
    const req = {
      method: 'GET',
      originalUrl: url,
      baseUrl: '',
      route: undefined as { path: string } | undefined,
    };
    const res = Object.assign(new EventEmitter(), { statusCode: 200 });
    return { req, res, routePath };
  }

  it('ghi một mẫu theo route và mã trạng thái khi response gửi xong', async () => {
    const { registry, middleware } = setup();
    const { req, res } = fakeRequest('/api/transactions/abc-123?x=1');
    const next = vi.fn();

    middleware.use(
      req as unknown as Request,
      res as unknown as Response,
      next as NextFunction,
    );
    // Router của Express gắn req.route sau middleware, trước khi response gửi xong
    req.route = { path: '/api/transactions/:id' };
    res.statusCode = 404;
    res.emit('finish');

    expect(next).toHaveBeenCalledOnce();
    const text = await registry.metrics();
    expect(text).toContain(
      'http_request_duration_seconds_count{method="GET",route="/api/transactions/:id",status_code="404"} 1',
    );
    expect(text).not.toContain('abc-123');
  });

  it('không đo chính endpoint /api/metrics', async () => {
    const { registry, middleware } = setup();
    const { req, res } = fakeRequest('/api/metrics');
    const next = vi.fn();

    middleware.use(
      req as unknown as Request,
      res as unknown as Response,
      next as NextFunction,
    );
    res.emit('finish');

    expect(next).toHaveBeenCalledOnce();
    expect(await registry.metrics()).not.toContain(
      'http_request_duration_seconds_count{',
    );
  });
});
