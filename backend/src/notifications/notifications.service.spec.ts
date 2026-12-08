import { EntityManager, Repository } from 'typeorm';
import {
  Notification,
  NotificationType,
} from './entities/notification.entity.js';
import { NOTIFICATIONS_CHANNEL } from './notification-events.js';
import { NotificationsService } from './notifications.service.js';

/** Giới hạn payload của pg_notify, tính bằng byte. */
const PG_NOTIFY_MAX_BYTES = 8000;

describe('NotificationsService', () => {
  const insertBuilder = {
    insert: vi.fn(),
    into: vi.fn(),
    values: vi.fn(),
    orIgnore: vi.fn(),
    returning: vi.fn(),
    execute: vi.fn(),
  };
  const manager = {
    createQueryBuilder: vi.fn(() => insertBuilder),
    query: vi.fn(),
  };
  // Hàm ghi chỉ dùng manager được truyền vào, không dùng repository
  const service = new NotificationsService(
    {} as Repository<Notification>,
  );
  const em = manager as unknown as EntityManager;
  const createdAt = new Date('2026-12-08T10:00:00.000Z');

  const input = {
    userId: 'user-2',
    type: NotificationType.TRANSFER_RECEIVED,
    transactionId: 'tx-1',
    data: {
      accountId: 'acc-2',
      amount: '500000.00',
      balanceAfter: '10500000.00',
      description: 'Trả tiền ăn trưa',
      counterpartyName: 'Nguyễn Văn An',
      counterpartyAccountNumber: '100000000001',
    },
  };

  /** Payload đã gửi qua pg_notify ở lần gọi thứ index. */
  const sentMessage = (index = 0): unknown => {
    const [sql, params] = manager.query.mock.calls[index] as [
      string,
      [string, string],
    ];
    expect(sql).toBe('SELECT pg_notify($1, $2)');
    expect(params[0]).toBe(NOTIFICATIONS_CHANNEL);
    return JSON.parse(params[1]);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    for (const step of ['insert', 'into', 'values', 'orIgnore', 'returning']) {
      insertBuilder[step as keyof typeof insertBuilder].mockReturnValue(
        insertBuilder,
      );
    }
    insertBuilder.execute.mockResolvedValue({
      raw: [{ id: 'noti-1', created_at: createdAt }],
    });
    manager.query.mockResolvedValue([]);
  });

  describe('notifyReceived()', () => {
    it('chèn qua manager được truyền vào, bỏ qua nếu trùng, để dùng chung transaction', async () => {
      await service.notifyReceived(em, input);

      expect(manager.createQueryBuilder).toHaveBeenCalled();
      expect(insertBuilder.into).toHaveBeenCalledWith(Notification);
      // read_at, created_at để DB đặt mặc định
      expect(insertBuilder.values).toHaveBeenCalledWith({
        userId: 'user-2',
        type: NotificationType.TRANSFER_RECEIVED,
        transactionId: 'tx-1',
        data: input.data,
      });
      expect(insertBuilder.orIgnore).toHaveBeenCalled();
    });

    it('gửi sự kiện notification cho người nhận, cùng dạng một phần tử của API danh sách', async () => {
      const view = await service.notifyReceived(em, input);

      expect(view).toEqual({
        id: 'noti-1',
        type: NotificationType.TRANSFER_RECEIVED,
        transactionId: 'tx-1',
        readAt: null,
        createdAt,
        data: input.data,
      });
      expect(manager.query).toHaveBeenCalledTimes(1);
      expect(sentMessage()).toEqual({
        userId: 'user-2',
        event: 'notification',
        data: { ...view, createdAt: createdAt.toISOString() },
      });
    });

    it('đã có thông báo cùng giao dịch, người nhận, loại thì không gửi lại, trả null', async () => {
      insertBuilder.execute.mockResolvedValue({ raw: [] });

      await expect(service.notifyReceived(em, input)).resolves.toBeNull();
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('ghi lỗi thì ném ra để transaction của thao tác rollback', async () => {
      insertBuilder.execute.mockRejectedValue(new Error('db down'));

      await expect(service.notifyReceived(em, input)).rejects.toThrow(
        'db down',
      );
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('pg_notify lỗi thì ném ra để transaction của thao tác rollback', async () => {
      manager.query.mockRejectedValue(new Error('notify failed'));

      await expect(service.notifyReceived(em, input)).rejects.toThrow(
        'notify failed',
      );
    });
  });

  describe('publishBalance()', () => {
    it('chỉ gửi sự kiện balance cho chủ tài khoản, không ghi hộp thông báo', async () => {
      await service.publishBalance(em, 'user-1', {
        accountId: 'acc-1',
        balance: '8500000.00',
        transactionId: 'tx-1',
      });

      expect(manager.createQueryBuilder).not.toHaveBeenCalled();
      expect(sentMessage()).toEqual({
        userId: 'user-1',
        event: 'balance',
        data: {
          accountId: 'acc-1',
          balance: '8500000.00',
          transactionId: 'tx-1',
        },
      });
    });
  });

  it('payload lớn nhất có thể vẫn dưới giới hạn 8000 byte của pg_notify', async () => {
    // Ký tự tiếng Việt có dấu tốn 3 byte UTF-8. Họ tên tối đa 100 ký tự, mô tả 140 ký tự
    const longest = {
      ...input,
      userId: '00000000-0000-0000-0000-000000000000',
      transactionId: '00000000-0000-0000-0000-000000000000',
      data: {
        accountId: '00000000-0000-0000-0000-000000000000',
        amount: '9999999999999999.99',
        balanceAfter: '9999999999999999.99',
        description: 'Ữ'.repeat(140),
        counterpartyName: 'Ữ'.repeat(100),
        counterpartyAccountNumber: '999999999999',
      },
    };
    insertBuilder.execute.mockResolvedValue({
      raw: [{ id: '00000000-0000-0000-0000-000000000000', created_at: createdAt }],
    });

    await service.notifyReceived(em, longest);

    const [, [, payload]] = manager.query.mock.calls[0] as [
      string,
      [string, string],
    ];
    expect(Buffer.byteLength(payload, 'utf8')).toBeLessThan(
      PG_NOTIFY_MAX_BYTES,
    );
  });
});
