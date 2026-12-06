import { Injectable, Logger } from '@nestjs/common';
import type { SmsSender } from './sms-sender.interface.js';

/** Gửi "SMS" bằng cách in ra log — dùng cho dev và e2e. */
@Injectable()
export class ConsoleSmsSender implements SmsSender {
  private readonly logger = new Logger(ConsoleSmsSender.name);

  async sendSms(phone: string, message: string): Promise<void> {
    this.logger.log(`[SMS -> ${phone}] ${message}`);
  }
}
