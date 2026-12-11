import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { buildCourierOverview } from './courier-range';
import type { OzoneExpressOverviewQueryDto } from './dto/ozoneexpress-overview-query.dto';

@Injectable()
export class OzoneExpressOverviewService {
  constructor(private readonly prisma: PrismaService) {}

  getOverview(storeId: string, query: OzoneExpressOverviewQueryDto) {
    return buildCourierOverview(
      this.prisma.ozoneExpressShipment,
      storeId,
      query,
    );
  }
}
