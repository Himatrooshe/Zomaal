import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { CourierStatusSyncService } from './courier-status-sync.service';
import { AmeexWebhookDto } from './dto/ameex-parcel.dto';

@ApiTags('Provider Webhooks')
@ApiConsumes('application/x-www-form-urlencoded', 'application/json')
@ApiProduces('application/json')
@Controller('shipping/ameex/webhook')
export class AmeexWebhookController {
  constructor(private readonly courierSync: CourierStatusSyncService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Receive an Ameex parcel status webhook',
    description:
      'Ameex sends form-urlencoded updates only for parcels created through its API. It does not sign them, so the payload only identifies the parcel: its status is read back from Ameex with the store credentials before anything is saved.',
  })
  @ApiBody({ type: AmeexWebhookDto })
  @ApiOkResponse({
    schema: {
      example: { received: true },
    },
  })
  receive(@Body() payload: Record<string, unknown>) {
    return this.courierSync.handleAmeexWebhook(payload);
  }
}
