import {
  loadScheduledJobsConfig,
  msUntilNextDailyRun,
  needsReconciliationCatchUp,
} from './scheduled-jobs.config.js';

describe('loadScheduledJobsConfig', () => {
  it('thiếu biến thì dùng mặc định: bật, 19:00 UTC, 5 phút', () => {
    expect(loadScheduledJobsConfig({})).toEqual({
      enabled: true,
      reconciliationAtUtcMinutes: 19 * 60,
      stuckScanIntervalMs: 300_000,
    });
  });

  it('đọc giá trị từ biến môi trường', () => {
    expect(
      loadScheduledJobsConfig({
        SCHEDULED_JOBS_ENABLED: 'FALSE',
        RECONCILIATION_DAILY_AT_UTC: '03:30',
        STUCK_SCAN_INTERVAL_MS: '60000',
      }),
    ).toEqual({
      enabled: false,
      reconciliationAtUtcMinutes: 3 * 60 + 30,
      stuckScanIntervalMs: 60_000,
    });
  });

  it.each([
    ['SCHEDULED_JOBS_ENABLED', 'yes'],
    ['RECONCILIATION_DAILY_AT_UTC', '24:00'],
    ['RECONCILIATION_DAILY_AT_UTC', '2:00'],
    ['STUCK_SCAN_INTERVAL_MS', '0'],
    ['STUCK_SCAN_INTERVAL_MS', '5m'],
  ])('%s=%s sai thì ném lỗi ngay khi khởi động', (name, value) => {
    expect(() => loadScheduledJobsConfig({ [name]: value })).toThrow(name);
  });
});

describe('msUntilNextDailyRun', () => {
  const at19 = 19 * 60;

  it('chưa đến giờ trong ngày thì chạy hôm nay', () => {
    expect(msUntilNextDailyRun(new Date('2026-12-01T18:30:00Z'), at19)).toBe(
      30 * 60_000,
    );
  });

  it('đã qua giờ thì chạy ngày mai', () => {
    expect(msUntilNextDailyRun(new Date('2026-12-01T19:00:01Z'), at19)).toBe(
      24 * 3_600_000 - 1000,
    );
  });

  it('đúng giờ thì hẹn sang ngày mai, không chạy lặp ngay', () => {
    expect(msUntilNextDailyRun(new Date('2026-12-01T19:00:00Z'), at19)).toBe(
      24 * 3_600_000,
    );
  });

  it('qua cuối tháng vẫn đúng', () => {
    expect(msUntilNextDailyRun(new Date('2026-12-31T20:00:00Z'), 60)).toBe(
      5 * 3_600_000,
    );
  });
});

describe('needsReconciliationCatchUp', () => {
  const now = new Date('2026-12-01T10:00:00Z');

  it('chưa từng đối soát định kỳ thì chạy bù', () => {
    expect(needsReconciliationCatchUp(null, now)).toBe(true);
  });

  it('lần gần nhất quá 24 giờ thì chạy bù', () => {
    expect(
      needsReconciliationCatchUp(new Date('2026-11-30T09:59:00Z'), now),
    ).toBe(true);
  });

  it('lần gần nhất trong 24 giờ thì không chạy bù', () => {
    expect(
      needsReconciliationCatchUp(new Date('2026-11-30T19:00:00Z'), now),
    ).toBe(false);
  });
});
