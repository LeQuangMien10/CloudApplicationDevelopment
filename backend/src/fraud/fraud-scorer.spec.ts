import type { Logger } from '@nestjs/common';
import { createFraudScorer, DisabledFraudScorer } from './fraud-scorer.js';

describe('createFraudScorer', () => {
  const logger = { warn: vi.fn() };

  beforeEach(() => logger.warn.mockClear());

  it.each([{}, { SCORING_URL: '' }, { SCORING_URL: '   ' }])(
    'SCORING_URL để trống (%o) thì không gọi dịch vụ, cảnh báo một lần',
    async (env) => {
      const scorer = createFraudScorer(env, logger as unknown as Logger);

      expect(scorer).toBeInstanceOf(DisabledFraudScorer);
      await expect(scorer.score({} as never)).resolves.toBeNull();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('SCORING_URL để trống'),
      );
    },
  );

  it('đã đặt SCORING_URL nhưng chưa có phần gọi HTTP thì vẫn chỉ dùng luật, báo rõ lý do', async () => {
    const scorer = createFraudScorer(
      { SCORING_URL: 'http://scoring:8000' },
      logger as unknown as Logger,
    );

    expect(scorer).toBeInstanceOf(DisabledFraudScorer);
    await expect(scorer.score({} as never)).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('chưa hỗ trợ gọi dịch vụ chấm điểm'),
    );
  });
});
