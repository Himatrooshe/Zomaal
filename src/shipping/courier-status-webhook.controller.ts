import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import { CourierStatusSyncService } from './courier-status-sync.service';

const RECEIVED = {
  description: 'Callback accepted. Unknown parcels are ignored.',
  schema: { example: { received: true } },
};
const UNCONFIRMED = {
  description: 'The courier could not confirm the status; retry later.',
  type: ApiErrorDto,
};
const LIMITED = {
  description: 'Too many callbacks for the same parcel.',
  type: ApiErrorDto,
};

@ApiTags('Provider Webhooks')
@ApiConsumes('application/json')
@ApiProduces('application/json')
@Controller('shipping')
export class CourierStatusWebhookController {
  constructor(private readonly courierSync: CourierStatusSyncService) {}

  @Post('forcelog/webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'receiveForceLogWebhook',
    summary: 'Receive a ForceLog parcel webhook',
    description:
      'Public callback endpoint for ForceLog. The payload only identifies the parcel: its status is read back from ForceLog with the store credentials before anything is saved.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: true,
      example: {
        event: 'parcel.updated',
        timestamp: '2026-01-01T10:00:00.000000Z',
        data: {
          parcel_code: 'TRACKING_CODE',
          status: 'IN_PROGRESS',
          secondary_status: 'NO_ANSWER',
          is_exchange: false,
          is_essayage: true,
        },
      },
    },
  })
  @ApiOkResponse(RECEIVED)
  @ApiTooManyRequestsResponse(LIMITED)
  @ApiServiceUnavailableResponse(UNCONFIRMED)
  forceLog(@Body() payload: Record<string, unknown>) {
    return this.courierSync.handleForceLogWebhook(payload);
  }

  @Post('ozoneexpress/webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'receiveOzoneExpressWebhook',
    summary: 'Receive an OzoneExpress parcel webhook',
    description:
      'Public callback endpoint for OzoneExpress, which does not sign its callbacks. The payload only identifies the parcel: its status is read back from OzoneExpress with the store credentials before anything is saved.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: true,
      example: {
        orderId: 'TRACKING_NUMBER',
        orderStatus: 'DELIVERED',
        situation: '',
        note: '',
      },
    },
  })
  @ApiOkResponse(RECEIVED)
  @ApiTooManyRequestsResponse(LIMITED)
  @ApiServiceUnavailableResponse(UNCONFIRMED)
  ozoneExpress(@Body() payload: Record<string, unknown>) {
    return this.courierSync.handleOzoneExpressWebhook(payload);
  }
}
