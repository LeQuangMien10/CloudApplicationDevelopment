/** Kênh gửi SMS trừu tượng (F11): dev dùng console, sau này thay provider thật
 * (AWS SNS, Twilio) bằng adapter mới mà không đụng nghiệp vụ OTP. */
export interface SmsSender {
  sendSms(phone: string, message: string): Promise<void>;
}
