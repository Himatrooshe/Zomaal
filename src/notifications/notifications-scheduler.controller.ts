import {
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApiExcludeController } from '@nestjs/swagger';
import { ShopOrdersService } from '../zomaal-shop/shop-orders.service';
import { NotificationsSchedulerGuard } from './notifications-scheduler.guard';
import {
  NotificationEvaluatorService,
  type EvaluationSummary,
} from './notification-evaluator.service';

@ApiExcludeController()
@UseGuards(NotificationsSchedulerGuard)
@Controller('internal/notifications')
export class NotificationsSchedulerController {
  private readonly logger = new Logger(NotificationsSchedulerController.name);

  constructor(
    private readonly evaluator: NotificationEvaluatorService,
    // Importing the Shop module here would create a module cycle.
    private readonly moduleRef: ModuleRef,
  ) {}

  @Post('run')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async run(): Promise<EvaluationSummary> {
    // First, so a delivered item is not reported as low in stock.
    try {
      const { repaired, failed } = await this.moduleRef
        .get(ShopOrdersService, { strict: false })
        .repairPackagingCredits();
      if (repaired || failed)
        this.logger.warn(
          `Shop delivery packaging: ${repaired} items repaired, ${failed} failed`,
        );
    } catch (error) {
      this.logger.error(`Packaging credit repair failed: ${String(error)}`);
    }
    return this.evaluator.runAll();
  }
}
