import type { SmsSender } from './sms-sender.interface.js';
import { ConsoleSmsSender } from './console-sms.sender.js';

/**
 * Chọn kênh SMS theo env, đọc lúc bootstrap: sai cấu hình thì ném lỗi ngay,
 * không được tưởng rằng đã gửi SMS thật. OTP_SANDBOX=true (trả mã OTP trong
 * response để test) chỉ hợp lệ khi SMS in ra console.
 */
export function resolveSmsSender(
  provider: string | undefined,
  otpSandboxOn: boolean,
): SmsSender {
  const isConsole = provider === undefined || provider === '' || provider === 'console';
  if (otpSandboxOn && !isConsole) {
    throw new Error(
      `OTP_SANDBOX=true chỉ hợp lệ với SMS_PROVIDER=console (đang đặt "${provider}") — tránh trả debugCode trong khi gửi SMS thật`,
    );
  }
  if (!isConsole) {
    throw new Error(
      `SMS_PROVIDER="${provider}" chưa có adapter — chỉ hỗ trợ 'console' (bỏ trống) cho đến khi viết adapter provider thật`,
    );
  }
  return new ConsoleSmsSender();
}
