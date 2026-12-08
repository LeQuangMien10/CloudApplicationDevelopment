import { loadNotificationsConfig } from './notifications.config.js';

describe('loadNotificationsConfig', () => {
  it('thiếu biến hoặc để trống thì dùng mặc định', () => {
    expect(
      loadNotificationsConfig({ NOTIFICATIONS_HEARTBEAT_MS: '  ' }),
    ).toEqual({
      maxStreamsPerUser: 5,
      heartbeatMs: 25_000,
      reconnectBaseMs: 1000,
      reconnectMaxMs: 30_000,
    });
  });

  it('đọc giá trị từ biến môi trường', () => {
    expect(
      loadNotificationsConfig({
        NOTIFICATIONS_MAX_STREAMS_PER_USER: '3',
        NOTIFICATIONS_HEARTBEAT_MS: '10000',
        NOTIFICATIONS_RECONNECT_BASE_MS: '500',
        NOTIFICATIONS_RECONNECT_MAX_MS: '5000',
      }),
    ).toEqual({
      maxStreamsPerUser: 3,
      heartbeatMs: 10_000,
      reconnectBaseMs: 500,
      reconnectMaxMs: 5000,
    });
  });

  it.each(['0', '-1', '1.5', 'abc'])(
    'giá trị %s không phải số nguyên dương thì ném lỗi khi khởi động',
    (raw) => {
      expect(() =>
        loadNotificationsConfig({ NOTIFICATIONS_MAX_STREAMS_PER_USER: raw }),
      ).toThrow('NOTIFICATIONS_MAX_STREAMS_PER_USER');
    },
  );

  it('thời gian chờ tối đa nhỏ hơn thời gian chờ đầu thì ném lỗi', () => {
    expect(() =>
      loadNotificationsConfig({
        NOTIFICATIONS_RECONNECT_BASE_MS: '5000',
        NOTIFICATIONS_RECONNECT_MAX_MS: '1000',
      }),
    ).toThrow('NOTIFICATIONS_RECONNECT_MAX_MS');
  });
});
