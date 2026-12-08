import { Module } from '@nestjs/common';
import { CurrencyService } from './currency.service';
import { ExchangeRateHistoryService } from './exchange-rate-history.service';
import { RedisModule } from '../redis/redis.module';

@Module({
  imports: [RedisModule],
  providers: [CurrencyService, ExchangeRateHistoryService],
  exports: [CurrencyService, ExchangeRateHistoryService],
})
export class CurrencyModule {}
