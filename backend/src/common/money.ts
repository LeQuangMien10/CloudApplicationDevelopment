/**
 * Quy ước tiền tệ:
 * - DB dùng numeric(18,2). TypeORM trả về dạng string, KHÔNG đổi sang number để cộng trừ.
 * - Cộng trừ số dư làm bằng SQL (balance = balance - :amount) trong DB transaction.
 * - API nhận và trả số tiền dạng string, ví dụ "1500000.00".
 */

/** Số dương, tối đa 16 chữ số phần nguyên và 2 chữ số thập phân. Không nhận 0. */
export const AMOUNT_REGEX = /^(?!0+(?:\.0{1,2})?$)\d{1,16}(?:\.\d{1,2})?$/;

export const DEFAULT_CURRENCY = 'VND';

/**
 * Hạn mức mỗi giao dịch, áp dụng cho chuyển khoản và nạp tiền: 1 tỷ đồng. Hằng số nghiệp vụ
 * trong code như LOCKOUT_THRESHOLD. Chặn gõ thừa số 0 (threat model rủi ro 7) và giữ số dư,
 * nhất là tài khoản quỹ luôn âm dần, xa giới hạn của numeric(18,2).
 */
export const MAX_TRANSACTION_AMOUNT = '1000000000.00';

/** Số tiền (đã qua AMOUNT_REGEX) có vượt hạn mức mỗi giao dịch không. So bằng BigInt. */
export function exceedsTransactionLimit(amount: string): boolean {
  return toMinorUnits(amount) > toMinorUnits(MAX_TRANSACTION_AMOUNT);
}

/**
 * Đưa số tiền đã qua AMOUNT_REGEX về đúng dạng DB trả về cho numeric(18,2),
 * ví dụ "0001000.5" → "1000.50", "1000" → "1000.00". Tính bằng BigInt, không qua number.
 */
export function normalizeAmount(amount: string): string {
  const minorUnits = toMinorUnits(amount);
  return `${minorUnits / 100n}.${(minorUnits % 100n).toString().padStart(2, '0')}`;
}

/**
 * Số tiền dạng chuỗi (đã qua AMOUNT_REGEX hoặc do DB trả về) đổi sang đơn vị nhỏ nhất
 * (1/100), ví dụ "1000.5" → 100050n. Dùng để so sánh số tiền mà không qua number.
 */
export function toMinorUnits(amount: string): bigint {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}
