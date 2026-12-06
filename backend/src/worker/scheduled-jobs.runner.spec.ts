import { HttpStatus, Logger } from '@nestjs/common';
import { AppException } from '../common/exceptions/app.exception.js';
import {
  type ReconciliationReport,
  ReconciliationStatus,
  ReconciliationTrigger,
} from '../reconciliation/entities/reconciliation-report.entity.js';
import type { ReconciliationService } from '../reconciliation/reconciliation.service.js';
import type {
  StuckTransactionsResult,
  StuckTransactionsService,
} from '../reconciliation/stuck-transactions.service.js';
import type { ScheduledJobsConfig } from './scheduled-jobs.config.js';
import { ScheduledJobsRunner } from './scheduled-jobs.runner.js';

describe('ScheduledJobsRunner', () => {
  const config: ScheduledJobsConfig = {
    enabled: true,
    // Giờ đối soát xa nên trong test chỉ có lần chạy bù lúc khởi động
    reconciliationAtUtcMinutes: 0,
    // Rất lâu: test nào thấy resolve được gọi lại là do khởi động hoặc config riêng của test
    stuckScanIntervalMs: 60_000,
  };
  const EMPTY: StuckTransactionsResult = { failed: [], needsReview: [] };
  const REPORT = {
    id: 'r1',
    status: ReconciliationStatus.OK,
  } as ReconciliationReport;

  const lastRunAt = vi.fn<(t: ReconciliationTrigger) => Promise<Date | null>>();
  const run = vi.fn<ReconciliationService['run']>();
  const resolve = vi.fn<() => Promise<StuckTransactionsResult>>();
  let runner: ScheduledJobsRunner;
  let logError: ReturnType<typeof vi.spyOn>;

  const create = (overrides: Partial<ScheduledJobsConfig> = {}) =>
    new ScheduledJobsRunner(
      { lastRunAt, run } as unknown as ReconciliationService,
      { resolve } as unknown as StuckTransactionsService,
      { ...config, ...overrides },
    );

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    lastRunAt.mockResolvedValue(new Date());
    run.mockResolvedValue(REPORT);
    resolve.mockResolvedValue(EMPTY);
    runner = create();
  });

  afterEach(async () => {
    await runner.stop();
    vi.restoreAllMocks();
  });

  it('SCHEDULED_JOBS_ENABLED=false thì không chạy job nào', async () => {
    runner = create({ enabled: false });
    runner.start();
    await new Promise((r) => setTimeout(r, 30));
    expect(lastRunAt).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('khởi động: quét giao dịch treo ngay, đối soát trong 24 giờ rồi thì không chạy bù', async () => {
    runner.start();
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(lastRunAt).toHaveBeenCalledWith(ReconciliationTrigger.SCHEDULED),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(run).not.toHaveBeenCalled();
  });

  it('chưa có đối soát định kỳ nào thì chạy bù ngay với trigger scheduled', async () => {
    lastRunAt.mockResolvedValue(null);
    runner.start();
    await vi.waitFor(() =>
      expect(run).toHaveBeenCalledWith({
        trigger: ReconciliationTrigger.SCHEDULED,
      }),
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('quét giao dịch treo lặp lại theo chu kỳ, lỗi một lần không làm dừng vòng', async () => {
    runner = create({ stuckScanIntervalMs: 10 });
    resolve.mockRejectedValueOnce(new Error('connection lost'));
    runner.start();
    await vi.waitFor(() =>
      expect(resolve.mock.calls.length).toBeGreaterThanOrEqual(3),
    );
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining('connection lost'),
    );
  });

  it('đang có lần đối soát khác chạy thì bỏ qua, không coi là lỗi', async () => {
    lastRunAt.mockResolvedValue(null);
    run.mockRejectedValue(
      new AppException(
        'RECONCILIATION_IN_PROGRESS',
        'Đang chạy',
        HttpStatus.CONFLICT,
      ),
    );
    runner.start();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(logError).not.toHaveBeenCalled();
  });

  it('stop chờ job đang chạy xong rồi mới resolve, không hẹn lần chạy mới', async () => {
    runner = create({ stuckScanIntervalMs: 10 });
    let finish!: () => void;
    resolve.mockImplementationOnce(
      () => new Promise((r) => (finish = () => r(EMPTY))),
    );
    runner.start();
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));

    let stopped = false;
    const stopping = runner.stop().then(() => (stopped = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(stopped).toBe(false);

    finish();
    await stopping;
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('start hai lần thì báo lỗi', () => {
    runner.start();
    expect(() => runner.start()).toThrow();
  });
});
