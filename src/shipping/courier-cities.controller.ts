import { Controller, Get, UseGuards } from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import { PermissionGuard } from '../access/permission.guard';
import { PERMISSIONS } from '../access/permissions';
import { RequirePermission } from '../access/require-permission.decorator';
import type { StoreAccess } from '../access/store-access.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import { CathedisService } from './cathedis.service';
import { OlivraisonService } from './olivraison.service';

@ApiTags('Shipping Integrations')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@RequirePermission(PERMISSIONS.ORDERS_VIEW)
@Controller('shipping')
@ApiUnauthorizedResponse({
  description: 'Missing, invalid, expired, or non-access Zomaal bearer token.',
  type: ApiErrorDto,
})
@ApiForbiddenResponse({
  description: 'The orders.view permission is required.',
  type: ApiErrorDto,
})
@ApiBadGatewayResponse({
  description: 'The courier returned a malformed or failed response.',
  type: ApiErrorDto,
})
@ApiServiceUnavailableResponse({
  description: 'The courier is currently unreachable.',
  type: ApiErrorDto,
})
export class CourierCitiesController {
  constructor(
    private readonly cathedis: CathedisService,
    private readonly olivraison: OlivraisonService,
  ) {}

  @Get('cathedis/cities')
  @ApiOperation({
    summary: 'List Cathedis cities and sectors',
    operationId: 'listCathedisCities',
    description:
      'Cities returned unchanged by Cathedis. When dispatching, send a city `name` as `destinationCity` and one of its sector names as `destinationSector`. No connected Cathedis account is required.',
  })
  @ApiOkResponse({
    description: 'Cathedis city catalog.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        example: {
          id: 1,
          name: 'Example city',
          displayName: 'Example city',
          sectors: [{ id: 2, name: 'Autre' }],
        },
      },
    },
  })
  getCathedisCities() {
    return this.cathedis.cities();
  }

  @Get('olivraison/cities')
  @ApiOperation({
    summary: 'List Olivraison cities',
    operationId: 'listOlivraisonCities',
    description:
      'Cities returned unchanged by Olivraison; it may use an array or an object envelope. When dispatching, send the city name as `destinationCity`. Requires a connected Olivraison account.',
  })
  @ApiOkResponse({
    description: 'Olivraison city catalog.',
    schema: {
      oneOf: [
        { type: 'array', items: {} },
        { type: 'object', additionalProperties: true },
      ],
    },
  })
  @ApiBadRequestResponse({
    description: 'Olivraison refused the saved credentials.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'No Olivraison account is connected.',
    type: ApiErrorDto,
  })
  getOlivraisonCities(@CurrentStoreAccess() access: StoreAccess) {
    return this.olivraison.cities(access.storeId);
  }
}
