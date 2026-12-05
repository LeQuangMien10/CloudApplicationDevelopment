import { Module } from '@nestjs/common';
import { resolveSmsSender } from './sms.factory.js';

/** Token inject của kênh SMS. OtpService inject qua @Inject('SMS_SENDER'). */
export const SMS_SENDER = 'SMS_SENDER';

@Module({
  providers: [
    {
      provide: SMS_SENDER,
      useFactory: () =>
        resolveSmsSender(process.env.SMS_PROVIDER, process.env.OTP_SANDBOX === 'true'),
    },
  ],
  exports: [SMS_SENDER],
})
export class SmsModule {}
