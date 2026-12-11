import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { buildCourierOverview } from './courier-range';
import type { ForceLogOverviewQueryDto } from './dto/forcelog-overview-query.dto';

@Injectable()
export class ForceLogOverviewService {
  constructor(private readonly prisma: PrismaService) {}

  getOverview(storeId: string, query: ForceLogOverviewQueryDto) {
    return buildCourierOverview(this.prisma.forceLogShipment, storeId, query);
  }
}
