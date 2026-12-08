/**
 * Thời điểm hết hạn (mili giây) của token Bearer trong header Authorization.
 *
 * Chỉ đọc claim `exp`, không kiểm tra chữ ký: chỉ gọi sau JwtAuthGuard, khi token đã được xác
 * thực. Đọc trực tiếp để không phải lấy JwtService từ AuthModule (module đó không export).
 * Không đọc được thì trả null.
 */
export function bearerTokenExpiresAt(
  authorization: string | undefined,
): number | null {
  const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const { exp } = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as { exp?: unknown };
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null;
  } catch {
    return null;
  }
}
