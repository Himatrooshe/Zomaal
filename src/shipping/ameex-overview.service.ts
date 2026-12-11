import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { buildCourierOverview } from './courier-range';
import type { AmeexOverviewQueryDto } from './dto/ameex-overview-query.dto';

@Injectable()
export class AmeexOverviewService {
  constructor(private readonly prisma: PrismaService) {}

  getOverview(storeId: string, query: AmeexOverviewQueryDto) {
    return buildCourierOverview(this.prisma.ameexShipment, storeId, query);
  }
}
