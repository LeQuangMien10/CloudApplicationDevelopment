import { OutboxEventType } from '../outbox/entities/outbox-event.entity.js';
import { OutboxHandlerRegistry } from './outbox-handler.registry.js';
import { OutboxPoller } from './outbox-poller.js';
import type { OutboxWorkerConfig } from './outbox-worker.config.js';
import type { OutboxProcessor } from './outbox.processor.js';

describe('OutboxPoller', () => {
  const config: OutboxWorkerConfig = {
    // Nghỉ rất lâu: test nào thấy processBatch được gọi lại là do không nghỉ, hoặc stop cắt ngang
    pollIntervalMs: 60_000,
    batchSize: 3,
    maxAttempts: 3,
    backoffBaseMs: 5000,
    backoffMaxMs: 60_000,
  };
  const processBatch = vi.fn<(signal?: AbortSignal) => Promise<number>>();
  let poller: OutboxPoller;

  beforeEach(() => {
    vi.clearAllMocks();
    const registry = new OutboxHandlerRegistry();
    registry.register(OutboxEventType.TRANSFER_COMPLETED, async () => {});
    poller = new OutboxPoller(
      { processBatch } as unknown as OutboxProcessor,
      registry,
      config,
    );
  });

  afterEach(async () => {
    await poller.stop();
  });

  it('lô đầy thì poll tiếp ngay, lô chưa đầy thì nghỉ', async () => {
    processBatch
      .mockResolvedValueOnce(config.batchSize)
      .mockResolvedValueOnce(config.batchSize)
      .mockResolvedValue(1);

    poller.start();

    await vi.waitFor(() => expect(processBatch).toHaveBeenCalledTimes(3));
    // Lần 3 chưa đầy lô nên đang nghỉ 60 giây, không gọi thêm
    await new Promise((r) => setTimeout(r, 50));
    expect(processBatch).toHaveBeenCalledTimes(3);
  });

  it('processBatch lỗi thì vòng không dừng, nghỉ rồi thử lại', async () => {
    const fast = new OutboxPoller(
      { processBatch } as unknown as OutboxProcessor,
      new OutboxHandlerRegistry(),
      { ...config, pollIntervalMs: 10 },
    );
    processBatch
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValue(0);

    fast.start();
    try {
      // Lần 1 lỗi, các lần sau vẫn được gọi
      await vi.waitFor(() =>
        expect(processBatch.mock.calls.length).toBeGreaterThanOrEqual(3),
      );
    } finally {
      await fast.stop();
    }
  });

  it('stop lúc đang nghỉ thì dừng ngay, không chờ hết pollIntervalMs', async () => {
    processBatch.mockResolvedValue(0);
    poller.start();
    await vi.waitFor(() => expect(processBatch).toHaveBeenCalledTimes(1));

    const started = Date.now();
    await poller.stop();

    expect(Date.now() - started).toBeLessThan(1000);
    expect(processBatch).toHaveBeenCalledTimes(1);
  });

  it('stop lúc đang xử lý thì báo hủy cho processBatch và chờ nó xong', async () => {
    let finish!: (n: number) => void;
    processBatch.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    poller.start();
    await vi.waitFor(() => expect(processBatch).toHaveBeenCalledTimes(1));
    const signal = processBatch.mock.calls[0][0]!;

    let stopped = false;
    const stopping = poller.stop().then(() => (stopped = true));
    await new Promise((r) => setTimeout(r, 20));

    expect(signal.aborted).toBe(true);
    expect(stopped).toBe(false);

    finish(config.batchSize);
    await stopping;
    // Dù lô đầy, đã dừng thì không lấy thêm
    expect(processBatch).toHaveBeenCalledTimes(1);
  });

  it('không cho start hai lần', () => {
    processBatch.mockResolvedValue(0);
    poller.start();
    expect(() => poller.start()).toThrow('Vòng poll đã chạy');
  });
});
