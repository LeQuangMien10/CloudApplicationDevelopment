import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

const toLowerTrim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class RegisterDto {
  @ApiProperty({ example: 'Nguyễn Văn An' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  fullName: string;

  @ApiProperty({
    example: '0901234567',
    description: 'Số điện thoại di động Việt Nam, đã nhận mã OTP',
  })
  @Matches(/^(\+?84|0)\d{9}$/, {
    message: 'phone phải là số điện thoại di động Việt Nam hợp lệ',
  })
  phone: string;

  @ApiProperty({ example: '123456', description: 'Mã OTP 6 chữ số vừa nhận' })
  @Matches(/^\d{6}$/, { message: 'otpCode phải gồm 6 chữ số' })
  otpCode: string;

  @ApiPropertyOptional({ example: 'an@example.com' })
  @IsOptional()
  @Transform(toLowerTrim)
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @ApiProperty({
    example: 'Password@123',
    description: 'Ít nhất 8 ký tự, có chữ và số',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, {
    message: 'password phải có cả chữ và số',
  })
  password: string;
}

export class LoginDto {
  @ApiProperty({
    example: 'an@example.com',
    description: 'Email (staff) hoặc số điện thoại (khách, F12)',
  })
  @Transform(toLowerTrim)
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  identifier: string;

  @ApiProperty({ example: 'Password@123' })
  @IsString()
  @MaxLength(72)
  password: string;
}

export class LoginResponseDto {
  @ApiProperty()
  accessToken: string;

  @ApiProperty({ example: 900, description: 'Số giây token còn hiệu lực' })
  expiresIn: number;
}

export class OtpRequestDto {
  @ApiProperty({
    example: '0901234567',
    description: 'Số điện thoại di động Việt Nam, chuẩn hóa ở service',
  })
  @Matches(/^(\+?84|0)\d{9}$/, {
    message: 'phone phải là số điện thoại di động Việt Nam hợp lệ',
  })
  phone: string;
}

export class OtpRequestResponseDto {
  @ApiProperty({ example: 300, description: 'Số giây mã còn hiệu lực' })
  expiresIn: number;

  @ApiPropertyOptional({
    description:
      'Chỉ có khi OTP_SANDBOX=true — môi trường thật không bao giờ trả mã',
  })
  debugCode?: string;
}

export class RegisterResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  fullName: string;

  @ApiProperty({ description: 'SĐT E.164 không dấu' })
  phone: string;

  @ApiProperty({ nullable: true, description: 'Tùy chọn, chỉ lưu hồ sơ' })
  email: string | null;

  @ApiProperty({ description: 'Tài khoản VND tự tạo, số dư 0' })
  accountNumber: string;
}
