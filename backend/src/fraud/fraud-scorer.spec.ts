import type { Logger } from '@nestjs/common';
import {
  FRAUD_FEATURE_NAMES,
  type FraudFeatures,
} from './fraud-features.service.js';
import {
  createFraudScorer,
  DisabledFraudScorer,
  HttpFraudScorer,
  SCORING_MAX_FAILURES,
  SCORING_OPEN_MS,
  SCORING_TIMEOUT_MS,
} from './fraud-scorer.js';

const URL_SCORE = new URL('http://scoring:8000/score');

/** Đặc trưng hợp lệ, giá trị như ví dụ ở ai.md mục 7 */
const FEATURES: FraudFeatures = {
  log_amount: 16.52,
  amount_to_avg30: 12.4,
  tx_count_5m: 0,
  tx_count_1h: 1,
  tx_count_24h: 3,
  is_new_payee: 1,
  hour_sin: -0.71,
  hour_cos: 0.71,
  drain_ratio: 0.35,
  recipient_fan_in_24h: 2,
  sender_fan_in_24h: 0,
  account_age_days: 120.5,
};

const OK_BODY = {
  score: 0.81,
  threshold: 0.62,
  isAnomaly: true,
  modelVersion: 'if-dev',
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );

const networkError = () =>
  Promise.reject(
    new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
    }),
  );

describe('HttpFraudScorer', () => {
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const fetchFn = vi.fn<typeof fetch>();
  let clock: number;
  let scorer: HttpFraudScorer;

  beforeEach(() => {
    vi.clearAllMocks();
    clock = 1_000_000;
    scorer = new HttpFraudScorer(
      URL_SCORE,
      logger as unknown as Logger,
      fetchFn,
      () => clock,
    );
  });

  /** Gọi n lần, mỗi lần dịch vụ trả lỗi 503 */
  const failTimes = async (n: number) => {
    for (let i = 0; i < n; i++) {
      fetchFn.mockImplementationOnce(() => json({}, 503));
      await expect(scorer.score(FEATURES)).resolves.toBeNull();
    }
  };

  it('gửi POST đúng 12 trường dạng số, theo thứ tự FRAUD_FEATURE_NAMES, kèm timeout', async () => {
    fetchFn.mockImplementationOnce(() => json(OK_BODY));
    // Trường thừa ở đầu vào không được lọt vào body, dịch vụ sẽ trả 422
    const withExtra = { ...FEATURES, transactionId: 'x' } as FraudFeatures;

    await expect(scorer.score(withExtra)).resolves.toEqual({
      score: 0.81,
      isAnomaly: true,
      modelVersion: 'if-dev',
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(URL_SCORE);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual([...FRAUD_FEATURE_NAMES]);
    expect(Object.values(body).every((v) => typeof v === 'number')).toBe(true);
  });

  it('isAnomaly = false thì vẫn trả kết quả để handler log điểm', async () => {
    fetchFn.mockImplementationOnce(() =>
      json({ ...OK_BODY, score: 0.1, isAnomaly: false }),
    );

    await expect(scorer.score(FEATURES)).resolves.toEqual({
      score: 0.1,
      isAnomaly: false,
      modelVersion: 'if-dev',
    });
  });

  it.each([
    ['chuỗi', '3'],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['thiếu', undefined],
  ])(
    'đặc trưng %s thì không gọi dịch vụ, ghi log error, không tính cho bộ ngắt mạch',
    async (_, value) => {
      const bad = { ...FEATURES, tx_count_24h: value } as FraudFeatures;

      for (let i = 0; i < SCORING_MAX_FAILURES + 1; i++) {
        await expect(scorer.score(bad)).resolves.toBeNull();
      }

      expect(fetchFn).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('tx_count_24h'),
      );
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  it('422 thì ghi log error kèm detail, không tính cho bộ ngắt mạch', async () => {
    const detail = [{ type: 'extra_forbidden', loc: ['body', 'x'] }];
    fetchFn.mockImplementation(() => json({ detail }, 422));

    for (let i = 0; i < SCORING_MAX_FAILURES + 1; i++) {
      await expect(scorer.score(FEATURES)).resolves.toBeNull();
    }

    // Vẫn gọi mọi lần: 422 không làm mở mạch
    expect(fetchFn).toHaveBeenCalledTimes(SCORING_MAX_FAILURES + 1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('extra_forbidden'),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<Response>, string]>([
    ['503', () => json({}, 503), 'HTTP 503'],
    ['500', () => json({}, 500), 'HTTP 500'],
    ['404, ví dụ SCORING_URL sai đường dẫn', () => json({}, 404), 'HTTP 404'],
    ['lỗi mạng', networkError, 'ECONNREFUSED'],
    [
      'quá thời gian',
      () => Promise.reject(new DOMException('aborted', 'TimeoutError')),
      `quá ${SCORING_TIMEOUT_MS} ms`,
    ],
    [
      'body không phải JSON',
      () => Promise.resolve(new Response('<html>', { status: 200 })),
      'sai định dạng',
    ],
    [
      'thiếu score',
      () => json({ ...OK_BODY, score: undefined }),
      'sai định dạng',
    ],
    [
      'score dạng chuỗi',
      () => json({ ...OK_BODY, score: '0.8' }),
      'sai định dạng',
    ],
    [
      'score ngoài 0 đến 1',
      () => json({ ...OK_BODY, score: 1.5 }),
      'sai định dạng',
    ],
    [
      'isAnomaly không phải boolean',
      () => json({ ...OK_BODY, isAnomaly: 1 }),
      'sai định dạng',
    ],
    [
      'thiếu modelVersion',
      () => json({ ...OK_BODY, modelVersion: undefined }),
      'sai định dạng',
    ],
  ])(
    '%s thì trả null, ghi scoring_unavailable, tính một lần lỗi',
    async (_, response, reason) => {
      fetchFn.mockImplementationOnce(response);

      await expect(scorer.score(FEATURES)).resolves.toBeNull();

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringMatching(/^scoring_unavailable: .*1\/5/),
      );
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(reason));
    },
  );

  it('dịch vụ treo thì hủy sau 300 ms', async () => {
    // fetch giả chỉ kết thúc khi signal hủy, như fetch thật
    fetchFn.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const started = performance.now();

    await expect(scorer.score(FEATURES)).resolves.toBeNull();

    expect(performance.now() - started).toBeLessThan(2000);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(`quá ${SCORING_TIMEOUT_MS} ms`),
    );
  });

  it('lỗi liên tiếp 5 lần thì ngừng gọi 30 giây, chỉ ghi log một lần lúc mở', async () => {
    await failTimes(SCORING_MAX_FAILURES);
    expect(logger.warn).toHaveBeenLastCalledWith(
      expect.stringContaining('ngừng gọi dịch vụ chấm điểm 30 giây'),
    );
    const warnings = logger.warn.mock.calls.length;

    // Trong 30 giây: không gọi, không ghi thêm log
    for (let i = 0; i < 10; i++) {
      clock += 1000;
      await expect(scorer.score(FEATURES)).resolves.toBeNull();
    }
    clock = 1_000_000 + SCORING_OPEN_MS - 1;
    await expect(scorer.score(FEATURES)).resolves.toBeNull();

    expect(fetchFn).toHaveBeenCalledTimes(SCORING_MAX_FAILURES);
    expect(logger.warn).toHaveBeenCalledTimes(warnings);
  });

  it('hết 30 giây thì thử một lần, thành công thì đóng mạch và đặt lại bộ đếm', async () => {
    await failTimes(SCORING_MAX_FAILURES);
    clock += SCORING_OPEN_MS;
    fetchFn.mockImplementationOnce(() => json(OK_BODY));

    await expect(scorer.score(FEATURES)).resolves.not.toBeNull();
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('hoạt động lại'),
    );

    // Bộ đếm về 0: cần đủ 5 lỗi mới mở lại
    await failTimes(SCORING_MAX_FAILURES - 1);
    fetchFn.mockImplementationOnce(() => json(OK_BODY));
    await expect(scorer.score(FEATURES)).resolves.not.toBeNull();
  });

  it('hết 30 giây mà lần thử vẫn lỗi thì mở lại ngay, thêm một dòng log', async () => {
    await failTimes(SCORING_MAX_FAILURES);
    const warnings = logger.warn.mock.calls.length;
    clock += SCORING_OPEN_MS;

    await failTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(warnings + 1);
    expect(logger.warn).toHaveBeenLastCalledWith(
      expect.stringContaining('ngừng gọi'),
    );

    clock += 1000;
    await expect(scorer.score(FEATURES)).resolves.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(SCORING_MAX_FAILURES + 1);
  });

  it('lỗi xen kẽ thành công thì không mở mạch', async () => {
    for (let i = 0; i < 3; i++) {
      await failTimes(SCORING_MAX_FAILURES - 1);
      fetchFn.mockImplementationOnce(() => json(OK_BODY));
      await expect(scorer.score(FEATURES)).resolves.not.toBeNull();
    }

    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('ngừng gọi'),
    );
  });
});

describe('createFraudScorer', () => {
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };

  beforeEach(() => vi.clearAllMocks());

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

  it.each([
    ['http://scoring:8000', 'http://scoring:8000/score'],
    ['http://scoring:8000/', 'http://scoring:8000/score'],
    [' http://localhost:8000 ', 'http://localhost:8000/score'],
    ['https://example.test/ai/', 'https://example.test/ai/score'],
  ])(
    'SCORING_URL = %j thì gọi dịch vụ tại %s, ghi log một lần',
    (url, expected) => {
      const scorer = createFraudScorer(
        { SCORING_URL: url },
        logger as unknown as Logger,
      );

      expect(scorer).toBeInstanceOf(HttpFraudScorer);
      expect(logger.log).toHaveBeenCalledTimes(1);
      expect(logger.log).toHaveBeenCalledWith(
        expect.stringContaining(expected),
      );
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  it.each(['scoring:8000', 'không phải url', 'ftp://scoring:8000'])(
    'SCORING_URL = %j sai thì ném lỗi lúc khởi động',
    (url) => {
      expect(() =>
        createFraudScorer({ SCORING_URL: url }, logger as unknown as Logger),
      ).toThrow(/SCORING_URL/);
    },
  );
});
