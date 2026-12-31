import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { StaffStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtTokenPayload } from './interfaces/jwt-payload.interface';
import { hashRefreshToken } from './refresh-token-hash.util';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

/**
 * Issues a merchant/staff access + refresh token pair and stores the refresh
 * token hash, which revokes any refresh token issued before it (one active
 * session per account). Every sign-in and renewal goes through here, so this is
 * where a deactivated staff member is refused.
 */
@Injectable()
export class AuthTokensService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {}

  async issue(
    userId: string,
    phone: string,
    rememberMe = false,
  ): Promise<TokenPair> {
    const secret = this.getJwtSecret();
    const rm = rememberMe ? { rm: true } : {};

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        { sub: userId, phone, type: 'access', ...rm } satisfies JwtTokenPayload,
        { secret, expiresIn: '15m' },
      ),
      this.jwtService.signAsync(
        {
          sub: userId,
          phone,
          type: 'refresh',
          ...rm,
        } satisfies JwtTokenPayload,
        {
          secret,
          expiresIn: rememberMe ? '30d' : '7d',
          jwtid: randomUUID(),
        },
      ),
    ]);

    // Checked in the same statement that opens the session, so a deactivation
    // happening at the same moment cannot leave a usable session behind.
    const { count } = await this.prisma.user.updateMany({
      where: {
        id: userId,
        OR: [
          { staffMembership: { is: null } },
          { staffMembership: { is: { status: StaffStatus.ACTIVE } } },
        ],
      },
      data: { hashedRefreshToken: hashRefreshToken(refreshToken) },
    });
    if (count === 0) {
      throw new UnauthorizedException(
        'This staff account has been deactivated',
      );
    }

    return { accessToken, refreshToken };
  }

  private getJwtSecret(): string {
    const jwtSecret = this.configService.get<string>('JWT_SECRET');
    if (!jwtSecret) {
      throw new UnauthorizedException('JWT secret is not configured');
    }
    return jwtSecret;
  }
}
