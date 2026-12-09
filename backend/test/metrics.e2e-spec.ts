import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Cần PostgreSQL đang chạy: docker compose up -d db (ở thư mục gốc repo)
describe('Metrics cho Prometheus (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/metrics trả định dạng Prometheus, có độ trễ theo mẫu route', async () => {
    await request(app.getHttpServer()).get('/api/health').expect(200);
    await request(app.getHttpServer())
      .get('/api/transactions/00000000-0000-0000-0000-000000000000')
      .expect(401);

    const res = await request(app.getHttpServer())
      .get('/api/metrics')
      .expect(200);

    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toContain(
      'http_request_duration_seconds_count{method="GET",route="/api/health",status_code="200"} 1',
    );
    // Nhãn là mẫu route, không chứa id thật
    expect(res.text).toContain(
      'route="/api/transactions/:id",status_code="401"',
    );
    expect(res.text).not.toContain('00000000-0000-0000-0000-000000000000');
    // Không tự đo chính nó
    expect(res.text).not.toContain('route="/api/metrics"');
  });

  it('có metrics mức tải: tồn đọng outbox và metrics mặc định của Node', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/metrics')
      .expect(200);

    expect(res.text).toMatch(/banking_outbox_events\{status="pending"\} \d+/);
    expect(res.text).toMatch(/banking_outbox_events\{status="failed"\} \d+/);
    expect(res.text).toMatch(/banking_outbox_oldest_pending_seconds \d/);
    expect(res.text).toContain('process_resident_memory_bytes');
    expect(res.text).toContain('nodejs_eventloop_lag_seconds');
  });

  it('không có trong Swagger', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/docs-json')
      .expect(200);
    expect(Object.keys((res.body as { paths: object }).paths)).not.toContain(
      '/api/metrics',
    );
  });
});
