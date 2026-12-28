import {
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { CourierSyncSchedulerGuard } from './courier-sync-scheduler.guard';
import { CourierStatusSyncService } from './courier-status-sync.service';

@ApiExcludeController()
@UseGuards(CourierSyncSchedulerGuard)
@Controller('internal/shipping/couriers')
export class CourierSyncSchedulerController {
  constructor(private readonly sync: CourierStatusSyncService) {}

  @Post('sync')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  synchronize() {
    return this.sync.syncAllActiveConnections();
  }
}
