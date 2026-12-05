import { Inject, Injectable, Logger } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppException } from '../common/exceptions/app.exception.js';
import {
  ReconciliationStatus,
  ReconciliationTrigger,
} from '../reconciliation/entities/reconciliation-report.entity.js';
import { ReconciliationService } from '../reconciliation/reconciliation.service.js';
import { StuckTransactionsService } from '../reconciliation/stuck-transactions.service.js';
import {
  msUntilNextDailyRun,
  needsReconciliationCatchUp,
  SCHEDULED_JOBS_CONFIG,
  type ScheduledJobsConfig,
} from './scheduled-jobs.config.js';

interface ScheduledJob {
  name: string;
  /** Chạy một lần ngay khi worker khởi động hay không */
  runOnStart(): Promise<boolean>;
  /** Thời gian chờ đến lần chạy kế tiếp, tính từ lúc lần trước chạy xong */
  nextDelayMs(now: Date): number;
  run(): Promise<void>;
}

/**
 * Phụ trách: TV1 Miền. Job định kỳ của worker (F7).
 *
 * - Đối soát mỗi ngày lúc RECONCILIATION_DAILY_AT_UTC. Khởi động mà lần đối soát định kỳ gần
 *   nhất đã quá 24 giờ (worker tắt lúc đến giờ) thì chạy bù ngay.
 * - Quét giao dịch treo mỗi STUCK_SCAN_INTERVAL_MS, chạy một lần ngay khi khởi động.
 *
 * Mỗi job là một vòng lặp riêng: chạy xong mới hẹn lần sau nên một job không bao giờ chạy chồng
 * lên chính nó. Job lỗi chỉ ghi log, vòng lặp chạy tiếp. Nhiều worker cùng chạy vẫn an toàn:
 * đối soát có khóa advisory (worker sau nhận RECONCILIATION_IN_PROGRESS và bỏ qua), quét giao
 * dịch treo dùng SKIP LOCKED.
 */
@Injectable()
export class ScheduledJobsRunner {
  private readonly logger = new Logger(ScheduledJobsRunner.name);
  private abort: AbortController | null = null;
  private loops: Promise<void>[] = [];

  constructor(
    private readonly reconciliation: ReconciliationService,
    private readonly stuckTransactions: StuckTransactionsService,
    @Inject(SCHEDULED_JOBS_CONFIG)
    private readonly config: ScheduledJobsConfig,
  ) {}

  /** Chạy các job ở nền. Tắt bằng SCHEDULED_JOBS_ENABLED=false thì không làm gì. */
  start(): void {
    if (this.abort) throw new Error('Job định kỳ đã chạy');
    if (!this.config.enabled) {
      this.logger.log('Job định kỳ đang tắt (SCHEDULED_JOBS_ENABLED=false)');
      return;
    }
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.loops = this.jobs().map((job) => this.loop(job, signal));

    const at = this.config.reconciliationAtUtcMinutes;
    const hhmm = `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
    this.logger.log(
      `Bắt đầu job định kỳ: đối soát mỗi ngày lúc ${hhmm} UTC, ` +
        `quét giao dịch treo mỗi ${this.config.stuckScanIntervalMs} ms`,
    );
  }

  /** Ngừng hẹn lần chạy mới và chờ job đang chạy xong. Resolve rồi mới đóng kết nối DB. */
  async stop(): Promise<void> {
    this.abort?.abort();
    await Promise.all(this.loops);
    this.abort = null;
    this.loops = [];
  }

  private jobs(): ScheduledJob[] {
    return [
      {
        name: 'đối soát',
        runOnStart: async () =>
          needsReconciliationCatchUp(
            await this.reconciliation.lastRunAt(
              ReconciliationTrigger.SCHEDULED,
            ),
            new Date(),
          ),
        nextDelayMs: (now) =>
          msUntilNextDailyRun(now, this.config.reconciliationAtUtcMinutes),
        run: () => this.runReconciliation(),
      },
      {
        name: 'quét giao dịch treo',
        runOnStart: () => Promise.resolve(true),
        nextDelayMs: () => this.config.stuckScanIntervalMs,
        run: () => this.runStuckScan(),
      },
    ];
  }

  private async loop(job: ScheduledJob, signal: AbortSignal): Promise<void> {
    let runNow = false;
    try {
      runNow = await job.runOnStart();
    } catch (err) {
      this.logError(job, err);
    }
    if (runNow && !signal.aborted) await this.runSafely(job);

    while (!signal.aborted) {
      // Hủy signal thì sleep reject ngay, vòng while thoát ở lần kiểm tra kế tiếp
      const slept = await sleep(job.nextDelayMs(new Date()), true, {
        signal,
      }).catch(() => false);
      if (!slept || signal.aborted) break;
      await this.runSafely(job);
    }
  }

  private async runSafely(job: ScheduledJob): Promise<void> {
    try {
      await job.run();
    } catch (err) {
      this.logError(job, err);
    }
  }

  private logError(job: ScheduledJob, err: unknown): void {
    this.logger.error(
      `Job ${job.name} lỗi, chờ lần chạy sau: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  private async runReconciliation(): Promise<void> {
    try {
      const report = await this.reconciliation.run({
        trigger: ReconciliationTrigger.SCHEDULED,
      });
      // Lệch thì ReconciliationService đã ghi log warn kèm số liệu
      if (report.status === ReconciliationStatus.OK) {
        this.logger.log(
          `Đối soát ${report.id}: khớp, ${report.accountsChecked} tài khoản, ` +
            `${report.transactionsChecked} giao dịch, ${report.durationMs} ms`,
        );
      }
    } catch (err) {
      if (
        err instanceof AppException &&
        err.code === 'RECONCILIATION_IN_PROGRESS'
      ) {
        this.logger.log('Đang có lần đối soát khác chạy, bỏ qua lần này');
        return;
      }
      throw err;
    }
  }

  private async runStuckScan(): Promise<void> {
    // StuckTransactionsService tự ghi log khi có giao dịch bị hủy hoặc cần kiểm tra tay
    await this.stuckTransactions.resolve();
  }
}
