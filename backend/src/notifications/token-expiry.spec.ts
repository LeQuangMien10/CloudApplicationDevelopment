import { bearerTokenExpiresAt } from './token-expiry.js';

/** JWT chỉ có phần payload đúng, header và chữ ký không cần hợp lệ. */
function token(payload: unknown): string {
  const part = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `eyJhbGciOiJIUzI1NiJ9.${part}.signature`;
}

describe('bearerTokenExpiresAt', () => {
  it('đổi exp (giây) sang mili giây', () => {
    expect(bearerTokenExpiresAt(`Bearer ${token({ sub: 'u', exp: 1700000000 })}`)).toBe(
      1_700_000_000_000,
    );
  });

  it('không phân biệt hoa thường của Bearer', () => {
    expect(bearerTokenExpiresAt(`bearer ${token({ exp: 1 })}`)).toBe(1000);
  });

  it.each([
    ['thiếu header', undefined],
    ['không phải Bearer', `Basic ${token({ exp: 1 })}`],
    ['không có exp', `Bearer ${token({ sub: 'u' })}`],
    ['exp không phải số', `Bearer ${token({ exp: '1' })}`],
    ['payload không phải JSON', 'Bearer aaa.bm90LWpzb24.sig'],
    ['token thiếu phần payload', 'Bearer abc'],
  ])('%s thì trả null', (_, header) => {
    expect(bearerTokenExpiresAt(header)).toBeNull();
  });
});
