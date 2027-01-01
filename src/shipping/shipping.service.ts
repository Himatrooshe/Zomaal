import { findOzoneExpressCityId } from './ozoneexpress-city';
import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ForceLogClient } from './forcelog.client';
import { ForceLogConnectionService } from './forcelog-connection.service';
import type { ConnectForceLogDto } from './dto/forcelog-connection.dto';
import type {
  ForceLogParcelDto,
  ForceLogRelaunchDto,
  ForceLogRelaunchZoneDto,
} from './dto/forcelog-parcel.dto';
import type { ForceLogPickupDto } from './dto/forcelog-pickup.dto';
import type { ForceLogProductDto } from './dto/forcelog-product.dto';
import type { ForceLogReturnRequestDto } from './dto/forcelog-return.dto';
import type {
  ForceLogShipmentQueryDto,
  ForceLogSyncQueryDto,
} from './dto/forcelog-shipment-query.dto';
import type { ForceLogOverviewQueryDto } from './dto/forcelog-overview-query.dto';
import { ForceLogShipmentService } from './forcelog-shipment.service';
import { ForceLogOverviewService } from './forcelog-overview.service';
import { OzoneExpressClient } from './ozoneexpress.client';
import { OzoneExpressConnectionService } from './ozoneexpress-connection.service';
import type { ConnectOzoneExpressDto } from './dto/ozoneexpress-connection.dto';
import type {
  OzoneExpressDeliveryNoteParcelsDto,
  OzoneExpressParcelDto,
} from './dto/ozoneexpress-parcel.dto';
import type {
  OzoneExpressShipmentQueryDto,
  OzoneExpressSyncQueryDto,
} from './dto/ozoneexpress-shipment-query.dto';
import type { OzoneExpressOverviewQueryDto } from './dto/ozoneexpress-overview-query.dto';
import { OzoneExpressShipmentService } from './ozoneexpress-shipment.service';
import { OzoneExpressOverviewService } from './ozoneexpress-overview.service';
import { QuickLivraisonClient } from './quicklivraison.client';
import { QuickLivraisonConnectionService } from './quicklivraison-connection.service';
import { QuickLivraisonShipmentService } from './quicklivraison-shipment.service';
import { QuickLivraisonSyncService } from './quicklivraison-sync.service';
import { QuickLivraisonOverviewService } from './quicklivraison-overview.service';
import type { ConnectQuickLivraisonDto } from './dto/quicklivraison-connection.dto';
import type { QuickLivraisonBulkDeliveryDto } from './dto/quicklivraison-bulk-delivery.dto';
import type { QuickLivraisonDeliveryDto } from './dto/quicklivraison-delivery.dto';
import type { QuickLivraisonShipmentQueryDto } from './dto/quicklivraison-shipment-query.dto';
import type { QuickLivraisonOverviewQueryDto } from './dto/quicklivraison-overview-query.dto';
import { SenditClient } from './sendit.client';
import { SenditConnectionService } from './sendit-connection.service';
import { SenditShipmentService } from './sendit-shipment.service';
import { SenditSyncService } from './sendit-sync.service';
import { SenditOverviewService } from './sendit-overview.service';
import type { SenditDeliveryDto } from './dto/sendit-delivery.dto';
import type { SenditDistrictQueryDto } from './dto/sendit-district-query.dto';
import type { SenditLabelsDto } from './dto/sendit-labels.dto';
import type { SenditListQueryDto } from './dto/sendit-list-query.dto';
import type { SenditShipmentQueryDto } from './dto/sendit-shipment-query.dto';
import type { SenditSyncQueryDto } from './dto/sendit-sync-query.dto';
import type { SenditOverviewQueryDto } from './dto/sendit-overview-query.dto';
import type {
  SenditPickupDto,
  SenditUpdatePickupDto,
} from './dto/sendit-pickup.dto';
import type {
  SenditReturnDto,
  SenditUpdateReturnDto,
} from './dto/sendit-return.dto';

@Injectable()
export class ShippingService {
  private latestQuickLivraisonWebhook: {
    receivedAt: string;
    headers: Record<string, string | string[] | undefined>;
    payload: unknown;
  } | null = null;

  constructor(
    private readonly senditClient: SenditClient,
    private readonly senditConnectionService: SenditConnectionService,
    private readonly senditShipments: SenditShipmentService,
    private readonly senditSync: SenditSyncService,
    private readonly senditOverview: SenditOverviewService,
    private readonly quickLivraisonClient: QuickLivraisonClient,
    private readonly quickLivraisonConnectionService: QuickLivraisonConnectionService,
    private readonly quickLivraisonShipments: QuickLivraisonShipmentService,
    private readonly quickLivraisonSync: QuickLivraisonSyncService,
    private readonly quickLivraisonOverview: QuickLivraisonOverviewService,
    private readonly forceLogClient: ForceLogClient,
    private readonly forceLogConnectionService: ForceLogConnectionService,
    private readonly forceLogShipments: ForceLogShipmentService,
    private readonly forceLogOverview: ForceLogOverviewService,
    private readonly ozoneExpressClient: OzoneExpressClient,
    private readonly ozoneExpressConnectionService: OzoneExpressConnectionService,
    private readonly ozoneExpressShipments: OzoneExpressShipmentService,
    private readonly ozoneExpressOverview: OzoneExpressOverviewService,
    private readonly configService: ConfigService,
  ) {}

  connectSendit(
    storeId: string,
    payload: import('./dto/sendit-connection.dto').ConnectSenditDto,
  ) {
    return this.senditConnectionService.connect(storeId, payload);
  }

  checkSenditConnection(storeId: string) {
    return this.senditConnectionService.getStatus(storeId);
  }

  disconnectSendit(storeId: string) {
    return this.senditConnectionService.disconnect(storeId);
  }

  async listSenditDeliveries(storeId: string, query: SenditListQueryDto) {
    return this.senditClient.listDeliveries(
      storeId,
      await this.credentials(storeId),
      {
        page: query.page,
        querystring: query.querystring,
      },
    );
  }

  async createSenditDelivery(storeId: string, payload: SenditDeliveryDto) {
    const response = await this.senditClient.createDelivery(
      storeId,
      await this.credentials(storeId),
      payload,
    );
    await this.senditShipments.persistCreatedDelivery(
      storeId,
      payload,
      response,
    );
    return response;
  }

  getStoredSenditShipment(storeId: string, providerCode: string) {
    return this.senditShipments.getByProviderCode(storeId, providerCode);
  }

  listStoredSenditShipments(storeId: string, query: SenditShipmentQueryDto) {
    return this.senditShipments.list(storeId, query);
  }

  getStoredSenditTimeline(storeId: string, providerCode: string) {
    return this.senditShipments.getTimeline(storeId, providerCode);
  }

  syncSenditShipments(storeId: string, query: SenditSyncQueryDto) {
    return this.senditSync.sync(storeId, query);
  }

  getSenditOverview(storeId: string, query: SenditOverviewQueryDto) {
    return this.senditOverview.getOverview(storeId, query);
  }

  async getSenditDelivery(storeId: string, code: string) {
    return this.senditClient.getDelivery(
      storeId,
      await this.credentials(storeId),
      code,
    );
  }

  async updateSenditDelivery(
    storeId: string,
    code: string,
    payload: SenditDeliveryDto,
  ) {
    return this.senditClient.updateDelivery(
      storeId,
      await this.credentials(storeId),
      code,
      payload,
    );
  }

  async deleteSenditDelivery(storeId: string, code: string) {
    return this.senditClient.deleteDelivery(
      storeId,
      await this.credentials(storeId),
      code,
    );
  }

  async printSenditDeliveryLabels(storeId: string, payload: SenditLabelsDto) {
    return this.senditClient.printDeliveryLabels(
      storeId,
      await this.credentials(storeId),
      payload,
    );
  }

  async listSenditDeliveryStatuses(storeId: string) {
    return this.senditClient.listDeliveryStatuses(
      storeId,
      await this.credentials(storeId),
    );
  }

  async listSenditDistricts(storeId: string, query: SenditDistrictQueryDto) {
    return this.senditClient.listDistricts(
      storeId,
      await this.credentials(storeId),
      {
        page: query.page,
        querystring: query.querystring,
        'pickup-district': query.pickupDistrict,
      },
    );
  }

  async listSenditPickupCities(storeId: string) {
    return this.senditClient.listPickupCities(
      storeId,
      await this.credentials(storeId),
    );
  }

  async getSenditDistrict(storeId: string, id: number) {
    return this.senditClient.getDistrict(
      storeId,
      await this.credentials(storeId),
      id,
    );
  }

  async listSenditPickups(storeId: string, query: SenditListQueryDto) {
    return this.senditClient.listPickups(
      storeId,
      await this.credentials(storeId),
      {
        page: query.page,
        querystring: query.querystring,
      },
    );
  }

  async createSenditPickup(storeId: string, payload: SenditPickupDto) {
    return this.senditClient.createPickup(
      storeId,
      await this.credentials(storeId),
      payload,
    );
  }

  async getSenditPickup(storeId: string, code: string) {
    return this.senditClient.getPickup(
      storeId,
      await this.credentials(storeId),
      code,
    );
  }

  async updateSenditPickup(
    storeId: string,
    code: string,
    payload: SenditUpdatePickupDto,
  ) {
    return this.senditClient.updatePickup(
      storeId,
      await this.credentials(storeId),
      code,
      payload,
    );
  }

  async deleteSenditPickup(storeId: string, code: string) {
    return this.senditClient.deletePickup(
      storeId,
      await this.credentials(storeId),
      code,
    );
  }

  async listSenditReturns(storeId: string, query: SenditListQueryDto) {
    return this.senditClient.listReturns(
      storeId,
      await this.credentials(storeId),
      {
        page: query.page,
        querystring: query.querystring,
      },
    );
  }

  async createSenditReturn(storeId: string, payload: SenditReturnDto) {
    return this.senditClient.createReturn(
      storeId,
      await this.credentials(storeId),
      payload,
    );
  }

  async getSenditReturn(storeId: string, code: string) {
    return this.senditClient.getReturn(
      storeId,
      await this.credentials(storeId),
      code,
    );
  }

  async updateSenditReturn(
    storeId: string,
    code: string,
    payload: SenditUpdateReturnDto,
  ) {
    return this.senditClient.updateReturn(
      storeId,
      await this.credentials(storeId),
      code,
      payload,
    );
  }

  async deleteSenditReturn(storeId: string, code: string) {
    return this.senditClient.deleteReturn(
      storeId,
      await this.credentials(storeId),
      code,
    );
  }

  private credentials(storeId: string) {
    return this.senditConnectionService.getCredentials(storeId);
  }

  receiveSenditWebhook(
    headers: Record<string, string | string[] | undefined>,
    payload: unknown,
    rawBody?: Buffer,
  ) {
    return this.senditShipments.processStatusWebhook(headers, payload, rawBody);
  }

  connectQuickLivraison(storeId: string, payload: ConnectQuickLivraisonDto) {
    return this.quickLivraisonConnectionService.connect(storeId, payload);
  }

  checkQuickLivraisonConnection(storeId: string) {
    return this.quickLivraisonConnectionService.getStatus(storeId);
  }

  disconnectQuickLivraison(storeId: string) {
    return this.quickLivraisonConnectionService.disconnect(storeId);
  }

  async createQuickLivraisonDelivery(
    storeId: string,
    payload: QuickLivraisonDeliveryDto,
  ) {
    const response = await this.quickLivraisonClient.createDelivery(
      await this.quickLivraisonConnectionService.getApiKey(storeId),
      payload,
    );
    await this.quickLivraisonShipments.persistCreatedDelivery(
      storeId,
      payload,
      response,
    );
    return response;
  }

  async createQuickLivraisonBulkDeliveries(
    storeId: string,
    payload: QuickLivraisonBulkDeliveryDto,
  ) {
    const response = await this.quickLivraisonClient.createBulkDeliveries(
      await this.quickLivraisonConnectionService.getApiKey(storeId),
      payload.parcels,
    );
    await this.quickLivraisonShipments.persistBulkCreatedDeliveries(
      storeId,
      payload.parcels,
      response,
    );
    return response;
  }

  getQuickLivraisonShipment(storeId: string, trackingNumber: string) {
    return this.quickLivraisonShipments.getByProviderCode(
      storeId,
      trackingNumber,
    );
  }

  listQuickLivraisonShipments(
    storeId: string,
    query: QuickLivraisonShipmentQueryDto,
  ) {
    return this.quickLivraisonShipments.list(storeId, query);
  }

  getQuickLivraisonTimeline(storeId: string, trackingNumber: string) {
    return this.quickLivraisonShipments.getTimeline(storeId, trackingNumber);
  }

  syncQuickLivraisonShipments(storeId: string) {
    return this.quickLivraisonSync.sync(storeId);
  }

  getQuickLivraisonOverview(
    storeId: string,
    query: QuickLivraisonOverviewQueryDto,
  ) {
    return this.quickLivraisonOverview.getOverview(storeId, query);
  }

  async listQuickLivraisonDeliveries(storeId: string) {
    return this.quickLivraisonClient.listDeliveries(
      await this.quickLivraisonConnectionService.getApiKey(storeId),
    );
  }

  trackQuickLivraisonDelivery(trackingNumber: string) {
    return this.quickLivraisonClient.trackDelivery(trackingNumber);
  }

  async getQuickLivraisonProducts(storeId: string) {
    return this.quickLivraisonClient.getProducts(
      await this.quickLivraisonConnectionService.getApiKey(storeId),
    );
  }

  getQuickLivraisonCities() {
    return this.quickLivraisonClient.getCities();
  }

  getQuickLivraisonCitiesWithFeesAndDelays() {
    return this.quickLivraisonClient.getCitiesWithFeesAndDelays();
  }

  async receiveQuickLivraisonWebhook(
    headers: Record<string, string | string[] | undefined>,
    payload: unknown,
    rawBody?: Buffer,
  ) {
    const result = await this.quickLivraisonShipments.processStatusWebhook(
      headers,
      payload,
      rawBody,
    );

    this.latestQuickLivraisonWebhook = {
      receivedAt: new Date().toISOString(),
      headers: this.sanitizeWebhookHeaders(headers),
      payload,
    };

    return result;
  }

  getLatestQuickLivraisonWebhook() {
    this.assertWebhookDebugEnabled();

    return {
      success: true,
      data: this.latestQuickLivraisonWebhook,
    };
  }

  connectForceLog(storeId: string, payload: ConnectForceLogDto) {
    return this.forceLogConnectionService.connect(storeId, payload);
  }

  checkForceLogConnection(storeId: string) {
    return this.forceLogConnectionService.getStatus(storeId);
  }

  disconnectForceLog(storeId: string) {
    return this.forceLogConnectionService.disconnect(storeId);
  }

  async addForceLogParcel(storeId: string, payload: ForceLogParcelDto) {
    const response = await this.forceLogClient.addParcel(
      await this.forceLogConnectionService.getApiKey(storeId),
      payload,
    );
    await this.forceLogShipments.persistCreatedParcel(
      storeId,
      payload,
      response,
    );
    return response;
  }

  async getForceLogParcel(storeId: string, code: string) {
    const response = await this.forceLogClient.getParcel(
      await this.forceLogConnectionService.getApiKey(storeId),
      code,
    );
    await this.forceLogShipments.reconcileProviderParcel(
      storeId,
      code,
      response,
    );
    return response;
  }

  listForceLogShipments(storeId: string, query: ForceLogShipmentQueryDto) {
    return this.forceLogShipments.list(storeId, query);
  }

  getForceLogShipment(storeId: string, code: string) {
    return this.forceLogShipments.getByProviderCode(storeId, code);
  }

  getForceLogTimeline(storeId: string, code: string) {
    return this.forceLogShipments.getTimeline(storeId, code);
  }

  refreshForceLogShipment(storeId: string, code: string) {
    return this.forceLogShipments.refresh(storeId, code);
  }

  syncForceLogShipments(storeId: string, query: ForceLogSyncQueryDto) {
    return this.forceLogShipments.sync(storeId, query);
  }

  getForceLogOverview(storeId: string, query: ForceLogOverviewQueryDto) {
    return this.forceLogOverview.getOverview(storeId, query);
  }

  async relaunchForceLogParcel(storeId: string, payload: ForceLogRelaunchDto) {
    return this.forceLogClient.relaunchParcel(
      await this.forceLogConnectionService.getApiKey(storeId),
      payload,
    );
  }

  async relaunchForceLogParcelZone(
    storeId: string,
    payload: ForceLogRelaunchZoneDto,
  ) {
    return this.forceLogClient.relaunchParcelZone(
      await this.forceLogConnectionService.getApiKey(storeId),
      payload,
    );
  }

  async deleteForceLogParcel(storeId: string, code: string) {
    const response = await this.forceLogClient.deleteParcel(
      await this.forceLogConnectionService.getApiKey(storeId),
      code,
    );
    await this.forceLogShipments.reconcileProviderDeletion(
      storeId,
      code,
      response,
    );
    return response;
  }

  async getForceLogParcelSticker(storeId: string, code: string) {
    return this.forceLogClient.getParcelSticker(
      await this.forceLogConnectionService.getApiKey(storeId),
      code,
    );
  }

  async createForceLogPickup(storeId: string, payload: ForceLogPickupDto) {
    return this.forceLogClient.createPickup(
      await this.forceLogConnectionService.getApiKey(storeId),
      payload,
    );
  }

  async getForceLogCities(storeId: string) {
    return this.forceLogClient.getCities(
      await this.forceLogConnectionService.getApiKey(storeId),
    );
  }

  async getForceLogStock(storeId: string) {
    return this.forceLogClient.getStock(
      await this.forceLogConnectionService.getApiKey(storeId),
    );
  }

  async addForceLogProduct(storeId: string, payload: ForceLogProductDto) {
    return this.forceLogClient.addProduct(
      await this.forceLogConnectionService.getApiKey(storeId),
      payload,
    );
  }

  async getForceLogReturnEligibleParcels(storeId: string) {
    return this.forceLogClient.getReturnEligibleParcels(
      await this.forceLogConnectionService.getApiKey(storeId),
    );
  }

  async requestForceLogReturn(
    storeId: string,
    payload: ForceLogReturnRequestDto,
  ) {
    return this.forceLogClient.requestReturn(
      await this.forceLogConnectionService.getApiKey(storeId),
      payload,
    );
  }

  connectOzoneExpress(storeId: string, payload: ConnectOzoneExpressDto) {
    return this.ozoneExpressConnectionService.connect(storeId, payload);
  }

  checkOzoneExpressConnection(storeId: string) {
    return this.ozoneExpressConnectionService.getStatus(storeId);
  }

  disconnectOzoneExpress(storeId: string) {
    return this.ozoneExpressConnectionService.disconnect(storeId);
  }

  async addOzoneExpressParcel(storeId: string, payload: OzoneExpressParcelDto) {
    const response = await this.ozoneExpressClient.addParcel(
      await this.ozoneExpressConnectionService.getCredentials(storeId),
      payload,
    );
    await this.ozoneExpressShipments.persistCreatedParcel(
      storeId,
      payload,
      response,
    );
    return response;
  }

  async getOzoneExpressParcelInfo(storeId: string, trackingNumber: string) {
    const response = await this.ozoneExpressClient.getParcelInfo(
      await this.ozoneExpressConnectionService.getCredentials(storeId),
      trackingNumber,
    );
    await this.ozoneExpressShipments.reconcileParcelInfo(
      storeId,
      trackingNumber,
      response,
    );
    return response;
  }

  async trackOzoneExpress(storeId: string, trackingNumber: string | string[]) {
    const response = await this.ozoneExpressClient.track(
      await this.ozoneExpressConnectionService.getCredentials(storeId),
      trackingNumber,
    );
    await this.ozoneExpressShipments.reconcileTracking(storeId, response);
    return response;
  }

  listOzoneExpressShipments(
    storeId: string,
    query: OzoneExpressShipmentQueryDto,
  ) {
    return this.ozoneExpressShipments.list(storeId, query);
  }

  getOzoneExpressShipment(storeId: string, trackingNumber: string) {
    return this.ozoneExpressShipments.getByProviderCode(
      storeId,
      trackingNumber,
    );
  }

  getOzoneExpressTimeline(storeId: string, trackingNumber: string) {
    return this.ozoneExpressShipments.getTimeline(storeId, trackingNumber);
  }

  refreshOzoneExpressShipment(storeId: string, trackingNumber: string) {
    return this.ozoneExpressShipments.refresh(storeId, trackingNumber);
  }

  syncOzoneExpressShipments(storeId: string, query: OzoneExpressSyncQueryDto) {
    return this.ozoneExpressShipments.sync(storeId, query);
  }

  getOzoneExpressOverview(
    storeId: string,
    query: OzoneExpressOverviewQueryDto,
  ) {
    return this.ozoneExpressOverview.getOverview(storeId, query);
  }

  async createOzoneExpressDeliveryNote(storeId: string) {
    return this.ozoneExpressClient.createDeliveryNote(
      await this.ozoneExpressConnectionService.getCredentials(storeId),
    );
  }

  async addOzoneExpressParcelsToDeliveryNote(
    storeId: string,
    payload: OzoneExpressDeliveryNoteParcelsDto,
  ) {
    return this.ozoneExpressClient.addParcelsToDeliveryNote(
      await this.ozoneExpressConnectionService.getCredentials(storeId),
      payload,
    );
  }

  async saveOzoneExpressDeliveryNote(storeId: string, ref: string) {
    return this.ozoneExpressClient.saveDeliveryNote(
      await this.ozoneExpressConnectionService.getCredentials(storeId),
      ref,
    );
  }

  getOzoneExpressDeliveryNotePdfLinks(ref: string) {
    return this.ozoneExpressClient.getDeliveryNotePdfLinks(ref);
  }

  getOzoneExpressCities() {
    return this.ozoneExpressClient.getCities();
  }

  async resolveOzoneExpressCityId(city: string): Promise<string> {
    let catalog: unknown;
    try {
      catalog = await this.ozoneExpressClient.getCities();
    } catch {
      throw new ServiceUnavailableException(
        'The OzoneExpress city list could not be loaded. Try again later',
      );
    }
    return findOzoneExpressCityId(catalog, city);
  }

  private assertWebhookDebugEnabled() {
    if (this.configService.get<string>('WEBHOOK_DEBUG_ENABLED') !== 'true') {
      throw new NotFoundException('Webhook debug endpoint is disabled');
    }
  }

  private sanitizeWebhookHeaders(
    headers: Record<string, string | string[] | undefined>,
  ) {
    const allowedHeaders = [
      'content-type',
      'user-agent',
      'x-webhook-event',
      'x-forwarded-for',
    ];

    return Object.fromEntries(
      Object.entries(headers).filter(([key]) =>
        allowedHeaders.includes(key.toLowerCase()),
      ),
    );
  }
}
