import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { buildCourierOverview } from './courier-range';
import type { QuickLivraisonOverviewQueryDto } from './dto/quicklivraison-overview-query.dto';

@Injectable()
export class QuickLivraisonOverviewService {
  constructor(private readonly prisma: PrismaService) {}

  getOverview(storeId: string, query: QuickLivraisonOverviewQueryDto) {
    return buildCourierOverview(
      this.prisma.quickLivraisonShipment,
      storeId,
      query,
    );
  }
}
