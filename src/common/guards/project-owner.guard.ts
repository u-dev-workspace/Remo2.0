import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Пропускает только владельца проекта (Project.clientId) и ADMIN.
 * Ставить после JwtGuard. Id проекта берётся из параметра маршрута
 * `:projectId` или `:id`.
 */
@Injectable()
export class ProjectOwnerGuard implements CanActivate {
  constructor(private prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<any>();
    const user = req.user;
    if (!user?.id) throw new ForbiddenException('Unauthorized');

    const projectId: string | undefined = req.params?.projectId ?? req.params?.id;
    if (!projectId) throw new ForbiddenException('Project id missing');

    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { clientId: true },
    });
    if (!project) throw new NotFoundException('Project not found');

    if (user.role === 'ADMIN') return true;
    if (project.clientId !== user.id) {
      throw new ForbiddenException('You are not the owner of this project');
    }
    return true;
  }
}
