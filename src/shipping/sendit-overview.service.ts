import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { buildCourierOverview } from './courier-range';
import type { SenditOverviewQueryDto } from './dto/sendit-overview-query.dto';

@Injectable()
export class SenditOverviewService {
  constructor(private readonly prisma: PrismaService) {}

  getOverview(storeId: string, query: SenditOverviewQueryDto) {
    return buildCourierOverview(this.prisma.senditShipment, storeId, query);
  }
}
