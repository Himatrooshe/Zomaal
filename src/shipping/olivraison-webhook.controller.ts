import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { OlivraisonService } from './olivraison.service';

@ApiTags('Provider Webhooks')
@Controller('shipping/olivraison/webhook')
export class OlivraisonWebhookController {
  constructor(private readonly olivraison: OlivraisonService) {}

  @Post(':token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Receive an Olivraison package status webhook',
    description:
      'Olivraison does not sign callbacks, so each store gets a secret URL (see `webhookUrl` on the Olivraison connection status) to paste in its Olivraison dashboard. Body: `{ "payload": { "order_id": "<tracking ID>", "status": "<status code>" } }`. Replays of the same update are stored once.',
  })
  @ApiParam({ name: 'token', description: 'Secret per-store webhook token.' })
  @ApiOkResponse({ schema: { example: { received: true, applied: true } } })
  @ApiUnauthorizedResponse({ description: 'Unknown webhook token.' })
  receive(
    @Param('token') token: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.olivraison.handleWebhook(token, body);
  }
}
