import { describe, expect, it } from 'vitest';
import { ConsoleSmsSender } from './console-sms.sender.js';
import { resolveSmsSender } from './sms.factory.js';

describe('resolveSmsSender — chọn kênh SMS, sai cấu hình thì fail-fast', () => {
  it('bỏ trống hoặc console thì dùng ConsoleSmsSender', () => {
    expect(resolveSmsSender(undefined, false)).toBeInstanceOf(ConsoleSmsSender);
    expect(resolveSmsSender('console', false)).toBeInstanceOf(ConsoleSmsSender);
  });

  it('provider lạ thì ném lỗi lúc bootstrap, không tưởng rằng đã gửi SMS thật', () => {
    expect(() => resolveSmsSender('sns', false)).toThrowError(/SMS_PROVIDER/);
  });

  it('OTP_SANDBOX bật với console thì hợp lệ (sandbox chỉ dùng khi SMS in ra console)', () => {
    expect(resolveSmsSender('console', true)).toBeInstanceOf(ConsoleSmsSender);
  });

  it('OTP_SANDBOX bật với provider lạ thì ném lỗi — tránh trả debugCode trong khi gửi SMS thật', () => {
    expect(() => resolveSmsSender('sns', true)).toThrowError(/OTP_SANDBOX/);
  });
});
