import { SetMetadata } from '@nestjs/common';
import { UserRole } from '@prisma/client';

export const ROLES_KEY = 'roles';

/**
 * Ограничивает маршрут или контроллер перечисленными ролями.
 * Работает только вместе с `@UseGuards(JwtGuard, RolesGuard)`.
 */
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);
