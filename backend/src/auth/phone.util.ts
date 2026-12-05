/** SĐT hợp lệ: 84 + 9 chữ số (E.164 không dấu), ví dụ 84901234567. */
const VALID_PHONE = /^84\d{9}$/;

/**
 * Chuẩn hóa SĐT Việt Nam về E.164 không dấu (F11, design.md §2): bỏ mọi ký tự
 * không phải chữ số (giữ + ở đầu), bắt đầu bằng 0 thì thay bằng 84, +84/84 giữ
 * nguyên. Không khớp ^84\d{9}$ thì trả null — người gọi quyết định báo lỗi.
 */
export function normalizePhone(raw: string): string | null {
  const trimmed = raw.trim();
  const digits = trimmed
    .replace(/^\+/, '')
    .replace(/\D+/g, '');
  const normalized = digits.startsWith('0') ? `84${digits.slice(1)}` : digits;
  return VALID_PHONE.test(normalized) ? normalized : null;
}
