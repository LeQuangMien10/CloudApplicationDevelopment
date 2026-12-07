import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { OtpRequestDto, RegisterDto } from './auth.dto.js';

const registerBase = {
  fullName: 'Test User',
  otpCode: '123456',
  password: 'Password@123',
};

describe('DTO phone regex (F11) — chặn hình dạng SĐT sai ngay ở DTO', () => {
  it.each(['0901234567', '84901234567', '+84901234567'])(
    'OtpRequestDto nhận %s',
    async (phone) => {
      const dto = plainToInstance(OtpRequestDto, { phone });
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    },
  );

  it.each(['84abc', 'xyz0123456789'])(
    'OtpRequestDto từ chối %s — nhánh regex không neo đầy đủ phải bị sửa',
    async (phone) => {
      const dto = plainToInstance(OtpRequestDto, { phone });
      const errors = await validate(dto);
      expect(errors.find((e) => e.property === 'phone')).toBeDefined();
    },
  );

  it.each(['0901234567', '84901234567', '+84901234567'])(
    'RegisterDto nhận %s',
    async (phone) => {
      const dto = plainToInstance(RegisterDto, { ...registerBase, phone });
      const errors = await validate(dto);
      expect(errors.find((e) => e.property === 'phone')).toBeUndefined();
    },
  );

  it.each(['84abc', 'xyz0123456789'])(
    'RegisterDto từ chối %s',
    async (phone) => {
      const dto = plainToInstance(RegisterDto, { ...registerBase, phone });
      const errors = await validate(dto);
      expect(errors.find((e) => e.property === 'phone')).toBeDefined();
    },
  );
});
