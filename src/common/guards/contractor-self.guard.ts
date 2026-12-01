import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Пропускает только самого исполнителя (Contractor.userId) и ADMIN.
 * Ставить после JwtGuard. Id исполнителя берётся из параметра `:contractorId`.
 */
@Injectable()
export class ContractorSelfGuard implements CanActivate {
  constructor(private prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<any>();
    const user = req.user;
    if (!user?.id) throw new ForbiddenException('Unauthorized');

    const contractorId: string | undefined = req.params?.contractorId;
    if (!contractorId) throw new ForbiddenException('Contractor id missing');

    const contractor = await this.prisma.contractor.findUnique({
      where: { id: contractorId },
      select: { userId: true },
    });
    if (!contractor) throw new NotFoundException('Contractor not found');

    if (user.role === 'ADMIN') return true;
    if (contractor.userId !== user.id) {
      throw new ForbiddenException('You are not this contractor');
    }
    return true;
  }
}
