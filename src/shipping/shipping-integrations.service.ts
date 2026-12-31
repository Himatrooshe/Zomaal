import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ShippingShipmentStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ForceLogConnectionService } from './forcelog-connection.service';
import { OzoneExpressConnectionService } from './ozoneexpress-connection.service';
import { QuickLivraisonConnectionService } from './quicklivraison-connection.service';
import { SenditConnectionService } from './sendit-connection.service';
import { AmeexConnectionService } from './ameex-connection.service';
import { CathedisService } from './cathedis.service';
import { DigylogService } from './digylog.service';
import { OlivraisonService } from './olivraison.service';
import type {
  ShippingAuthFieldDto,
  ShippingCompanyCode,
  ShippingIntegrationCredentialsDto,
} from './dto/shipping-integration.dto';
import type { ShippingIntegrationQueryDto } from './dto/shipping-integration-query.dto';
import type { CreateShippingCourierSuggestionDto } from './dto/shipping-courier-suggestion.dto';

type CompanyDefinition = {
  code: ShippingCompanyCode;
  name: string;
  description: string;
  logoUrl: string | null;
  instructions: string;
  authFields: ShippingAuthFieldDto[];
};

const secureField = (
  key: string,
  label: string,
  placeholder: string,
): ShippingAuthFieldDto => ({
  key,
  label,
  placeholder,
  inputType: 'secure_text',
  required: true,
  sensitive: true,
});

const textField = (
  key: string,
  label: string,
  placeholder: string,
): ShippingAuthFieldDto => ({
  key,
  label,
  placeholder,
  inputType: 'text',
  required: true,
  sensitive: false,
});

const COMPANY_DEFINITIONS: CompanyDefinition[] = [
  {
    code: 'sendit',
    name: 'Sendit',
    description: 'Moroccan delivery and COD service',
    logoUrl: null,
    instructions: 'Enter the API credentials from your Sendit account.',
    authFields: [
      textField('public_key', 'Public key', 'Enter your public key'),
      secureField('secret_key', 'Secret key', 'Enter your secret key'),
    ],
  },
  {
    code: 'quicklivraison',
    name: 'QuickLivraison',
    description: 'Moroccan delivery and fulfillment service',
    logoUrl: null,
    instructions: 'Enter your primary or subuser QuickLivraison API key.',
    authFields: [secureField('apiKey', 'API key', 'Enter your API key')],
  },
  {
    code: 'forcelog',
    name: 'ForceLog',
    description: 'Moroccan delivery and COD service',
    logoUrl: null,
    instructions: 'Enter the API key from your ForceLog account.',
    authFields: [secureField('apiKey', 'API key', 'Enter your API key')],
  },
  {
    code: 'ozoneexpress',
    name: 'OzoneExpress',
    description: 'Moroccan parcel delivery service',
    logoUrl: null,
    instructions: 'Enter your OzoneExpress customer ID and API key.',
    authFields: [
      textField('customerId', 'Customer ID', 'Enter your customer ID'),
      secureField('apiKey', 'API key', 'Enter your API key'),
    ],
  },
  {
    code: 'ameex',
    name: 'Ameex',
    description: 'Moroccan parcel delivery and COD service',
    logoUrl: null,
    instructions: 'Enter the API ID and API key from your Ameex account.',
    authFields: [
      textField('apiId', 'API ID', 'Enter your API ID'),
      secureField('apiKey', 'API key', 'Enter your API key'),
    ],
  },
  {
    code: 'olivraison',
    name: 'Olivraison',
    description: 'Moroccan e-commerce delivery and COD service',
    logoUrl: null,
    instructions:
      'Enter the API key and secret key from your Olivraison partner account. After connecting, paste the webhook URL shown on the connection into your Olivraison dashboard to receive live status updates.',
    authFields: [
      textField('apiKey', 'API key', 'Enter your API key'),
      secureField('secretKey', 'Secret key', 'Enter your secret key'),
    ],
  },
  {
    code: 'cathedis',
    name: 'Cathedis',
    description: 'Moroccan delivery and COD service',
    logoUrl: null,
    instructions:
      'Enter the username and password of your Cathedis account. Ask Cathedis to enable API access on the account if the connection is refused.',
    authFields: [
      textField('username', 'Username', 'Enter your Cathedis username'),
      secureField('password', 'Password', 'Enter your Cathedis password'),
    ],
  },
  {
    code: 'digylog',
    name: 'Digylog',
    description: 'Moroccan e-commerce delivery and COD service',
    logoUrl: null,
    instructions:
      "In Digylog, open Paramétrage > Configuration de l'API, create an application and enter its token here. For live status updates, set that application's webhook to this API's address followed by /shipping/digylog/webhook.",
    authFields: [secureField('apiKey', 'API token', 'Enter your API token')],
  },
];

// Display order from the product doc; QuickLivraison is not in the doc's
// list but stays supported for stores that already use it.
const DISPLAY_ORDER: ShippingCompanyCode[] = [
  'ameex',
  'sendit',
  'olivraison',
  'ozoneexpress',
  'cathedis',
  'digylog',
  'forcelog',
  'quicklivraison',
];
/** Couriers that need their flag set to `true` before stores can connect. */
const GATED_COMPANIES: Partial<Record<ShippingCompanyCode, string>> = {
  olivraison: 'OLIVRAISON_ENABLED',
  cathedis: 'CATHEDIS_ENABLED',
  digylog: 'DIGYLOG_ENABLED',
};

const COMPANIES = DISPLAY_ORDER.map(
  (code) => COMPANY_DEFINITIONS.find((company) => company.code === code)!,
);

const RESOLVED_STATUSES = [
  ShippingShipmentStatus.DELIVERED,
  ShippingShipmentStatus.CANCELLED,
  ShippingShipmentStatus.REFUSED,
  ShippingShipmentStatus.RETURN_PENDING,
  ShippingShipmentStatus.RETURN_IN_TRANSIT,
  ShippingShipmentStatus.RETURNED_TO_WAREHOUSE,
  ShippingShipmentStatus.RETURN_INSPECTION,
  ShippingShipmentStatus.RETURNED_TO_STOCK,
  ShippingShipmentStatus.RETURNED_TO_SELLER,
] as const;

type CompanyMetrics = {
  analyticsAvailable: boolean;
  totalShipments: number;
  activeShipments: number;
  dataUpdatedAt: string | null;
};

@Injectable()
export class ShippingIntegrationsService {
  constructor(
    private readonly senditConnection: SenditConnectionService,
    private readonly quickLivraisonConnection: QuickLivraisonConnectionService,
    private readonly forceLogConnection: ForceLogConnectionService,
    private readonly ozoneExpressConnection: OzoneExpressConnectionService,
    private readonly ameexConnection: AmeexConnectionService,
    private readonly olivraison: OlivraisonService,
    private readonly cathedis: CathedisService,
    private readonly digylog: DigylogService,
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /**
   * Olivraison, Cathedis and Digylog stay hidden from the connect list, and new
   * connections are refused, until each has passed a real-account test and
   * its flag is turned on. A store already connected still sees it.
   */
  private isOffered(code: ShippingCompanyCode): boolean {
    const flag = GATED_COMPANIES[code];
    return !flag || this.config?.get<string>(flag) === 'true';
  }

  async list(storeId: string, query: ShippingIntegrationQueryDto = {}) {
    const [statuses, metrics] = await Promise.all([
      Promise.all(
        COMPANIES.map(
          async (company) =>
            [
              company.code,
              await this.getStatus(company.code, storeId),
            ] as const,
        ),
      ),
      this.getCompanyMetrics(storeId),
    ]);
    const statusByCode = new Map(statuses);
    const search = query.search?.trim().toLocaleLowerCase();
    const companies = COMPANIES.filter((company) => {
      const status = statusByCode.get(company.code);
      if (!this.isOffered(company.code) && !status?.connected) return false;
      if (
        query.connected !== undefined &&
        status?.connected !== query.connected
      ) {
        return false;
      }
      return (
        !search ||
        company.name.toLocaleLowerCase().includes(search) ||
        company.description.toLocaleLowerCase().includes(search)
      );
    }).map((company) => {
      const status = statusByCode.get(company.code)!;
      return {
        code: company.code,
        name: company.name,
        description: company.description,
        logoUrl: company.logoUrl,
        status: 'available' as const,
        connected: status.connected,
        connectedAt: status.connectedAt,
        instructions: company.instructions,
        authFields: company.authFields,
        ...metrics.get(company.code)!,
      };
    });

    return {
      summary: {
        connectedCouriers: statuses.filter(([, status]) => status.connected)
          .length,
        totalShipments: sum(
          [...metrics.values()].map((item) => item.totalShipments),
        ),
        activeShipments: sum(
          [...metrics.values()].map((item) => item.activeShipments),
        ),
      },
      companies,
    };
  }

  async suggestCourier(
    userId: string,
    payload: CreateShippingCourierSuggestionDto,
  ) {
    const suggestion = await this.prisma.shippingCourierSuggestion.create({
      data: {
        userId,
        courierName: payload.courierName,
        website: payload.website || null,
        countryCode: payload.countryCode,
        notes: payload.notes || null,
      },
    });

    return {
      id: suggestion.id,
      courierName: suggestion.courierName,
      website: suggestion.website,
      countryCode: suggestion.countryCode,
      notes: suggestion.notes,
      status: 'PENDING' as const,
      createdAt: suggestion.createdAt.toISOString(),
    };
  }

  async connect(
    storeId: string,
    companyCode: string,
    credentials: ShippingIntegrationCredentialsDto,
    userId: string,
  ) {
    const company = this.getCompany(companyCode);
    if (!this.isOffered(company.code)) {
      throw new NotFoundException({
        statusCode: 404,
        error: 'Not Found',
        reason: 'COURIER_NOT_AVAILABLE',
        message: `${company.name} is not available yet`,
      });
    }
    const requiredFields = company.authFields.map((field) => field.key);
    this.assertCredentialFields(company.code, credentials, requiredFields);

    let status: {
      connected: boolean;
      connectedAt: string | null;
      message: string;
    };

    switch (company.code) {
      case 'sendit':
        status = await this.senditConnection.connect(storeId, {
          public_key: credentials.public_key!,
          secret_key: credentials.secret_key!,
        });
        break;
      case 'quicklivraison':
        status = await this.quickLivraisonConnection.connect(storeId, {
          apiKey: credentials.apiKey!,
        });
        break;
      case 'forcelog':
        status = await this.forceLogConnection.connect(storeId, {
          apiKey: credentials.apiKey!,
        });
        break;
      case 'ozoneexpress':
        status = await this.ozoneExpressConnection.connect(storeId, {
          customerId: credentials.customerId!,
          apiKey: credentials.apiKey!,
        });
        break;
      case 'ameex':
        status = await this.ameexConnection.connect(storeId, {
          apiId: credentials.apiId!,
          apiKey: credentials.apiKey!,
        });
        break;
      case 'olivraison':
        status = await this.olivraison.connect(storeId, userId, {
          apiKey: credentials.apiKey!,
          secretKey: credentials.secretKey!,
        });
        break;
      case 'cathedis':
        status = await this.cathedis.connect(storeId, userId, {
          username: credentials.username!,
          password: credentials.password!,
        });
        break;
      case 'digylog':
        status = await this.digylog.connect(storeId, userId, {
          apiKey: credentials.apiKey!,
        });
        break;
    }

    return this.normalizeStatus(company.code, status);
  }

  async disconnect(storeId: string, companyCode: string) {
    const company = this.getCompany(companyCode);
    let status: {
      connected: boolean;
      connectedAt: string | null;
      message: string;
    };

    switch (company.code) {
      case 'sendit':
        status = await this.senditConnection.disconnect(storeId);
        break;
      case 'quicklivraison':
        status = await this.quickLivraisonConnection.disconnect(storeId);
        break;
      case 'forcelog':
        status = await this.forceLogConnection.disconnect(storeId);
        break;
      case 'ozoneexpress':
        status = await this.ozoneExpressConnection.disconnect(storeId);
        break;
      case 'ameex':
        status = await this.ameexConnection.disconnect(storeId);
        break;
      case 'olivraison':
        status = await this.olivraison.disconnect(storeId);
        break;
      case 'cathedis':
        status = await this.cathedis.disconnect(storeId);
        break;
      case 'digylog':
        status = await this.digylog.disconnect(storeId);
        break;
    }

    return this.normalizeStatus(company.code, status);
  }

  private getCompany(companyCode: string): CompanyDefinition {
    const company = COMPANIES.find(
      (candidate) => candidate.code === companyCode,
    );
    if (!company) {
      throw new NotFoundException(
        `Shipping company '${companyCode}' was not found`,
      );
    }
    return company;
  }

  private getStatus(companyCode: ShippingCompanyCode, storeId: string) {
    switch (companyCode) {
      case 'sendit':
        return this.senditConnection.getStatus(storeId);
      case 'quicklivraison':
        return this.quickLivraisonConnection.getStatus(storeId);
      case 'forcelog':
        return this.forceLogConnection.getStatus(storeId);
      case 'ozoneexpress':
        return this.ozoneExpressConnection.getStatus(storeId);
      case 'ameex':
        return this.ameexConnection.getStatus(storeId);
      case 'olivraison':
        return this.olivraison.getStatus(storeId);
      case 'cathedis':
        return this.cathedis.getStatus(storeId);
      case 'digylog':
        return this.digylog.getStatus(storeId);
    }
  }

  private assertCredentialFields(
    companyCode: ShippingCompanyCode,
    credentials: ShippingIntegrationCredentialsDto,
    requiredFields: string[],
  ) {
    const suppliedFields = Object.entries(credentials)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key);
    const missing = requiredFields.filter(
      (field) => !suppliedFields.includes(field),
    );
    const unexpected = suppliedFields.filter(
      (field) => !requiredFields.includes(field),
    );

    if (missing.length > 0) {
      throw new BadRequestException(
        `Missing credential fields for ${companyCode}: ${missing.join(', ')}`,
      );
    }
    if (unexpected.length > 0) {
      throw new BadRequestException(
        `Unexpected credential fields for ${companyCode}: ${unexpected.join(', ')}`,
      );
    }
  }

  private normalizeStatus(
    companyCode: ShippingCompanyCode,
    status: { connected: boolean; connectedAt: string | null; message: string },
  ) {
    return {
      companyCode,
      connected: status.connected,
      connectedAt: status.connectedAt,
      message: status.message,
    };
  }

  private async getCompanyMetrics(storeId: string) {
    const delegates: Record<ShippingCompanyCode, MetricsDelegate> = {
      sendit: this.prisma.senditShipment,
      quicklivraison: this.prisma.quickLivraisonShipment,
      forcelog: this.prisma.forceLogShipment,
      ozoneexpress: this.prisma.ozoneExpressShipment,
      ameex: this.prisma.ameexShipment,
      olivraison: this.prisma.olivraisonShipment,
      cathedis: this.prisma.cathedisShipment,
      digylog: this.prisma.digylogShipment,
    };
    const entries = await Promise.all(
      COMPANIES.map(async ({ code }) => {
        const delegate = delegates[code];
        const [groups, latest] = await Promise.all([
          delegate.groupBy({
            by: ['normalizedStatus'],
            where: { storeId },
            _count: { _all: true },
          }) as Promise<StatusGroup[]>,
          delegate.findFirst({
            where: { storeId },
            orderBy: { updatedAt: 'desc' },
            select: { updatedAt: true },
          }) as Promise<{ updatedAt: Date } | null>,
        ]);
        return [
          code,
          trackedMetrics(groups, latest?.updatedAt ?? null),
        ] as const;
      }),
    );
    return new Map<ShippingCompanyCode, CompanyMetrics>(entries);
  }
}

type StatusGroup = {
  normalizedStatus: ShippingShipmentStatus;
  _count: { _all: number };
};
type MetricsDelegate = {
  groupBy(args: unknown): Promise<unknown>;
  findFirst(args: unknown): Promise<unknown>;
};

function trackedMetrics(
  groups: Array<{
    normalizedStatus: ShippingShipmentStatus;
    _count: { _all: number };
  }>,
  dataUpdatedAt: Date | null,
): CompanyMetrics {
  const totalShipments = sum(groups.map((group) => group._count._all));
  const resolvedShipments = sum(
    groups
      .filter((group) =>
        RESOLVED_STATUSES.includes(
          group.normalizedStatus as (typeof RESOLVED_STATUSES)[number],
        ),
      )
      .map((group) => group._count._all),
  );
  return {
    analyticsAvailable: true,
    totalShipments,
    activeShipments: totalShipments - resolvedShipments,
    dataUpdatedAt: dataUpdatedAt?.toISOString() ?? null,
  };
}

function sum(values: Iterable<number>) {
  let total = 0;
  for (const value of values) total += value;
  return total;
}
