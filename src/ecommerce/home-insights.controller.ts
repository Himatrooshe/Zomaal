import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { PermissionGuard } from '../access/permission.guard';
import { PERMISSIONS } from '../access/permissions';
import { RequirePermission } from '../access/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import { HomeInsightsResponseDto } from './dto/home-insights.dto';
import {
  OrderConfirmationResponseDto,
  UpdateOrderConfirmationDto,
} from './dto/order-confirmation.dto';
import { RevenueRangeQueryDto } from './dto/revenue-query.dto';
import { HomeInsightsService } from './home-insights.service';
import { OrderConfirmationService } from './order-confirmation.service';

@ApiTags('E-commerce Revenue')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@ApiUnauthorizedResponse({
  description: 'Missing or invalid Zomaal access token.',
  type: ApiErrorDto,
})
@ApiForbiddenResponse({
  description: 'The staff member lacks the required permission.',
  type: ApiErrorDto,
})
@Controller('ecommerce')
export class HomeInsightsController {
  constructor(
    private readonly insights: HomeInsightsService,
    private readonly confirmation: OrderConfirmationService,
  ) {}

  @Get('home/insights')
  @RequirePermission(PERMISSIONS.ANALYTICS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Figures for every Home tab with the change from the previous period',
    description:
      'Backs the Home dial tabs: Overview (income, revenue, profit, courier billing), Confirmation (AI confirmed, manually confirmed, pending, cancelled, failed), Shipping (status counts and the cost cards), Advertising (spend and the four platforms), Expenses and Returns. ' +
      'Every card has `change` against the period of the same length right before `from`, with `positive` telling the app whether to show it green or red. ' +
      'Omit `from` and `to` for all time (MAX): `comparisonPeriod` and every `change` are then null. Cards with `available: false` have no data source yet (pickup cost, other fees).',
  })
  @ApiOkResponse({ type: HomeInsightsResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid date range or timezone.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'The current user has not created a Zomaal store.',
    type: ApiErrorDto,
  })
  getInsights(
    @CurrentUser() user: JwtPayload,
    @Query() query: RevenueRangeQueryDto,
  ): Promise<HomeInsightsResponseDto> {
    return this.insights.get(user.userId, query);
  }

  @Patch('orders/:orderId/confirmation')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Record the confirmation call outcome for an order',
    description:
      'Marks the order confirmed, cancelled by the customer, failed (with a reason such as NO_ANSWER or WRONG_NUMBER) or back to pending, and adds an entry to the order timeline. ' +
      'This is a Zomaal record only: it does not cancel the order on the store platform and does not change stock or financials. Once an order is sent to a courier only CONFIRMED is accepted.',
  })
  @ApiParam({ name: 'orderId', format: 'uuid' })
  @ApiOkResponse({ type: OrderConfirmationResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid order ID or payload.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Order not found in the current store.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description:
      'The order is cancelled (cannot be confirmed) or already sent to a courier (only CONFIRMED is accepted).',
    type: ApiErrorDto,
  })
  updateConfirmation(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: UpdateOrderConfirmationDto,
  ): Promise<OrderConfirmationResponseDto> {
    return this.confirmation.update(user.userId, orderId, dto);
  }
}
