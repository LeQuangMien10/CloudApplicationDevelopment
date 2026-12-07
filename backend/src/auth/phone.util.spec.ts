import { describe, expect, it } from 'vitest';
import { normalizePhone } from './phone.util.js';

describe('normalizePhone — chuẩn hóa SĐT Việt Nam về E.164 không dấu', () => {
  it('bắt đầu bằng 0 thì thay bằng 84', () => {
    expect(normalizePhone('0901234567')).toBe('84901234567');
  });

  it('+84 thì bỏ dấu cộng, giữ nguyên chữ số', () => {
    expect(normalizePhone('+84901234567')).toBe('84901234567');
  });

  it('84 ở đầu thì giữ nguyên', () => {
    expect(normalizePhone('84901234567')).toBe('84901234567');
  });

  it('bỏ khoảng trắng và gạch ngang ở giữa', () => {
    expect(normalizePhone('84 901 234 567')).toBe('84901234567');
    expect(normalizePhone('0901-234-567')).toBe('84901234567');
  });

  it('chữ hoặc sai độ dài thì trả null', () => {
    expect(normalizePhone('abc')).toBeNull();
    expect(normalizePhone('090123456')).toBeNull();
    expect(normalizePhone('')).toBeNull();
  });
});
