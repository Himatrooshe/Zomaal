import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, StaffStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import type { CountryCode } from 'libphonenumber-js';
import {
  allowedPhoneCountries,
  assertPhoneCountryAllowed,
} from '../auth/phone-country-policy';
import { PrismaService } from '../prisma/prisma.service';
import {
  StoreAccessService,
  resolvePermissions,
} from '../access/store-access.service';
import {
  lockStaff,
  resumeSalarySchedule,
  salaryProfileData,
  toProfileResponse,
} from './staff-salary.service';
import type { Permission } from '../access/permissions';
import { isUniqueConstraintError } from '../common/prisma-errors.util';
import {
  CreateStaffDto,
  StaffDetailResponseDto,
  StaffListQueryDto,
  StaffListResponseDto,
  StaffResponseDto,
  UpdateStaffDto,
} from './dto/staff.dto';

const STAFF_INCLUDE = {
  user: { select: { phone: true } },
  role: { select: { id: true, name: true } },
  salaryProfile: {
    select: {
      baseSalary: true,
      frequency: true,
      nextPaymentDate: true,
    },
  },
} satisfies Prisma.StaffMemberInclude;

const STAFF_DETAIL_INCLUDE = {
  user: { select: { phone: true } },
  role: { select: { id: true, name: true, permissions: true } },
  salaryProfile: true,
} satisfies Prisma.StaffMemberInclude;

type StaffWithBasics = Prisma.StaffMemberGetPayload<{
  include: typeof STAFF_INCLUDE;
}>;
type StaffWithDetail = Prisma.StaffMemberGetPayload<{
  include: typeof STAFF_DETAIL_INCLUDE;
}>;

const BCRYPT_ROUNDS = 10;

@Injectable()
export class StaffService {
  private readonly allowedPhoneCountries: ReadonlySet<CountryCode>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storeAccess: StoreAccessService,
    configService: ConfigService,
  ) {
    this.allowedPhoneCountries = allowedPhoneCountries(configService);
  }

  async list(
    userId: string,
    query: StaffListQueryDto,
  ): Promise<StaffListResponseDto> {
    const { storeId } = await this.storeAccess.requireOwner(userId);

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const where: Prisma.StaffMemberWhereInput = {
      storeId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { user: { phone: { contains: query.search } } },
            ],
          }
        : {}),
    };

    const [staff, total, activeCount] = await Promise.all([
      this.prisma.staffMember.findMany({
        where,
        include: STAFF_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.staffMember.count({ where }),
      this.prisma.staffMember.count({
        where: { storeId, status: StaffStatus.ACTIVE },
      }),
    ]);

    return {
      staff: staff.map(toStaffResponse),
      total,
      activeCount,
      page,
      limit,
    };
  }

  async details(
    userId: string,
    staffId: string,
  ): Promise<StaffDetailResponseDto> {
    const { storeId } = await this.storeAccess.requireOwner(userId);
    const staff = await this.requireStaff(
      storeId,
      staffId,
      STAFF_DETAIL_INCLUDE,
    );
    return toStaffDetailResponse(staff);
  }

  async create(
    userId: string,
    dto: CreateStaffDto,
  ): Promise<StaffDetailResponseDto> {
    const { storeId } = await this.storeAccess.requireOwner(userId);
    assertPhoneCountryAllowed(dto.phone, this.allowedPhoneCountries);

    const existingPhone = await this.prisma.user.findUnique({
      where: { phone: dto.phone },
    });
    if (existingPhone) {
      throw new ConflictException('This phone number is already registered');
    }

    if (dto.roleId) {
      await this.requireRoleInStore(storeId, dto.roleId);
    }

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    try {
      const user = await this.prisma.user.create({
        data: {
          phone: dto.phone,
          passwordHash,
          onboardingComplete: true,
          staffMembership: {
            create: {
              storeId,
              status: dto.status ?? StaffStatus.ACTIVE,
              salaryProfile: dto.salary
                ? { create: salaryProfileData(dto.salary) }
                : undefined,
              name: dto.name,
              jobTitle: dto.jobTitle ?? null,
              photoUrl: dto.photoUrl ?? null,
              roleId: dto.roleId ?? null,
              permissionOverrides: dto.permissionOverrides ?? [],
            },
          },
        },
        include: { staffMembership: { include: STAFF_DETAIL_INCLUDE } },
      });
      return toStaffDetailResponse(user.staffMembership as StaffWithDetail);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new ConflictException('This phone number is already registered');
      }
      throw err;
    }
  }

  async update(
    userId: string,
    staffId: string,
    dto: UpdateStaffDto,
  ): Promise<StaffDetailResponseDto> {
    const { storeId } = await this.storeAccess.requireOwner(userId);
    const staff = await this.requireStaff(storeId, staffId, STAFF_INCLUDE);

    if (dto.phone && dto.phone !== staff.user.phone) {
      assertPhoneCountryAllowed(dto.phone, this.allowedPhoneCountries);
      const clash = await this.prisma.user.findUnique({
        where: { phone: dto.phone },
      });
      if (clash) {
        throw new ConflictException('This phone number is already registered');
      }
    }

    if (dto.roleId) {
      await this.requireRoleInStore(storeId, dto.roleId);
    }

    const passwordHash = dto.password
      ? await bcrypt.hash(dto.password, BCRYPT_ROUNDS)
      : undefined;

    // `user: { update }` is a nested relation write, which forces the
    // "Checked" StaffMemberUpdateInput variant — roleId must be expressed as
    // a `role` relation op (connect/disconnect) rather than the raw scalar.
    const roleOp =
      dto.roleId === undefined
        ? undefined
        : dto.roleId === null
          ? { disconnect: true }
          : { connect: { id: dto.roleId } };

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        await lockStaff(tx, storeId, staffId);
        // Before reading the profile, so an unchanged start date keeps the
        // resumed cursor rather than the paused one.
        await resumeSalaryIfReactivated(tx, staffId, dto.status);
        const currentProfile = dto.salary
          ? await tx.staffSalaryProfile.findUnique({
              where: { staffMemberId: staffId },
            })
          : null;
        const salaryData = dto.salary
          ? salaryProfileData(dto.salary, currentProfile)
          : undefined;
        return tx.staffMember.update({
          where: { id: staffId },
          data: {
            status: dto.status ?? undefined,
            salaryProfile: salaryData
              ? { upsert: { create: salaryData, update: salaryData } }
              : undefined,
            name: dto.name,
            jobTitle: dto.jobTitle,
            photoUrl: dto.photoUrl,
            role: roleOp,
            permissionOverrides: dto.permissionOverrides as
              | Permission[]
              | undefined,
            user: {
              update: {
                phone: dto.phone,
                passwordHash,
                ...endSessionIfDeactivated(dto.status),
              },
            },
          },
          include: STAFF_DETAIL_INCLUDE,
        });
      });
      return toStaffDetailResponse(updated);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new ConflictException('This phone number is already registered');
      }
      throw err;
    }
  }

  /**
   * Deactivate/reactivate — never delete (removal is deactivate-only).
   */
  async setStatus(
    userId: string,
    staffId: string,
    status: StaffStatus,
  ): Promise<StaffDetailResponseDto> {
    const { storeId } = await this.storeAccess.requireOwner(userId);
    await this.requireStaff(storeId, staffId, STAFF_INCLUDE);

    const updated = await this.prisma.$transaction(async (tx) => {
      await lockStaff(tx, storeId, staffId);
      await resumeSalaryIfReactivated(tx, staffId, status);
      return tx.staffMember.update({
        where: { id: staffId },
        data: {
          status,
          ...(status === StaffStatus.INACTIVE && {
            user: { update: endSessionIfDeactivated(status) },
          }),
        },
        include: STAFF_DETAIL_INCLUDE,
      });
    });

    return toStaffDetailResponse(updated);
  }

  private async requireStaff<T extends Prisma.StaffMemberInclude>(
    storeId: string,
    staffId: string,
    include: T,
  ): Promise<Prisma.StaffMemberGetPayload<{ include: T }>> {
    const staff = await this.prisma.staffMember.findFirst({
      where: { id: staffId, storeId },
      include,
    });
    if (!staff) {
      throw new NotFoundException('Staff member not found');
    }
    return staff;
  }

  private async requireRoleInStore(
    storeId: string,
    roleId: string,
  ): Promise<void> {
    const role = await this.prisma.role.findFirst({
      where: { id: roleId, storeId },
    });
    if (!role) {
      throw new NotFoundException('Role not found');
    }
  }
}

function toStaffResponse(staff: StaffWithBasics): StaffResponseDto {
  return {
    id: staff.id,
    name: staff.name,
    phone: staff.user.phone,
    jobTitle: staff.jobTitle,
    photoUrl: staff.photoUrl,
    status: staff.status,
    role: staff.role ? { id: staff.role.id, name: staff.role.name } : null,
    joinedAt: staff.joinedAt.toISOString(),
    lastActiveAt: staff.lastActiveAt?.toISOString() ?? null,
    lastLoginAt: staff.lastLoginAt?.toISOString() ?? null,
    baseSalary: staff.salaryProfile?.baseSalary.toFixed(2) ?? null,
    salaryFrequency: staff.salaryProfile?.frequency ?? null,
    nextPaymentDate:
      staff.salaryProfile?.nextPaymentDate?.toISOString() ?? null,
  };
}

/** A deactivated staff member must not be able to renew an open session. */
function endSessionIfDeactivated(status?: StaffStatus) {
  return status === StaffStatus.INACTIVE ? { hashedRefreshToken: null } : {};
}

function toStaffDetailResponse(staff: StaffWithDetail): StaffDetailResponseDto {
  return {
    ...toStaffResponse(staff),
    effectivePermissions: resolvePermissions(
      staff.role?.permissions ?? [],
      staff.permissionOverrides,
    ),
    hasOverrides: staff.permissionOverrides.length > 0,
    permissionOverrides: resolvePermissions([], staff.permissionOverrides),
    salaryProfile: staff.salaryProfile
      ? toProfileResponse(staff.salaryProfile)
      : null,
  };
}

/** Inactive -> active: skip salary occurrences that fell due while paused. */
async function resumeSalaryIfReactivated(
  tx: Prisma.TransactionClient,
  staffId: string,
  next: StaffStatus | null | undefined,
): Promise<void> {
  if (next !== StaffStatus.ACTIVE) return;
  const current = await tx.staffMember.findUnique({
    where: { id: staffId },
    select: { status: true },
  });
  if (current?.status === StaffStatus.INACTIVE)
    await resumeSalarySchedule(tx, staffId);
}
