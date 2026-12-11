import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StaffStatus } from '@prisma/client';
import {
  ALL_PERMISSIONS,
  PERMISSION_MODULES,
  type Permission,
  type PermissionModule,
} from '../permissions';

export class AccessMeResponseDto {
  @ApiProperty()
  storeId!: string;

  @ApiProperty()
  baseCurrency!: string;

  @ApiProperty({
    description: 'True when the caller owns the store. Owners manage staff/roles; staff never can.',
  })
  isOwner!: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'StaffMember id when the caller is staff; null for owners.',
  })
  staffMemberId!: string | null;

  @ApiPropertyOptional({
    enum: StaffStatus,
    nullable: true,
    description: 'Staff account status. Null for owners.',
  })
  status!: StaffStatus | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Assigned role name when the caller is staff; null for owners or unassigned staff.',
  })
  roleName!: string | null;

  @ApiProperty({
    enum: ALL_PERMISSIONS,
    isArray: true,
    description: 'Effective permissions for this session. Owners receive the full catalogue.',
  })
  effectivePermissions!: Permission[];

  @ApiProperty({
    description: 'Same permissions grouped by module for nav / Access Restricted screens.',
    type: 'object',
    additionalProperties: {
      type: 'array',
      items: { type: 'string', enum: ALL_PERMISSIONS },
    },
  })
  permissionsByModule!: Record<PermissionModule, Permission[]>;
}

export class PermissionDetailDto {
  @ApiProperty({ enum: ALL_PERMISSIONS, description: 'Permission key.' })
  key!: Permission;

  @ApiProperty({ description: 'Short toggle label.' })
  label!: string;

  @ApiProperty({ description: 'One-line note explaining the permission.' })
  description!: string;
}

export class PermissionModuleDto {
  @ApiProperty({ enum: Object.values(PERMISSION_MODULES) })
  module!: PermissionModule;

  @ApiProperty({ description: 'Module name shown in Staff Details.' })
  label!: string;

  @ApiProperty({ description: 'One-line note explaining the module.' })
  description!: string;

  @ApiProperty({
    description:
      'True when the module is not shown as a toggle. Its keys are still granted and enforced (analytics gates Home).',
  })
  hidden!: boolean;

  @ApiProperty({
    description:
      'False while no route checks this module yet (integrations). Granting it is stored but has no effect until it is enforced.',
  })
  enforced!: boolean;

  @ApiProperty({ enum: ALL_PERMISSIONS, isArray: true })
  permissions!: Permission[];

  @ApiProperty({
    type: [PermissionDetailDto],
    description: 'Same keys as `permissions`, with a label and note each.',
  })
  permissionDetails!: PermissionDetailDto[];
}

export class PermissionsCatalogueResponseDto {
  @ApiProperty({ type: [PermissionModuleDto] })
  modules!: PermissionModuleDto[];
}
