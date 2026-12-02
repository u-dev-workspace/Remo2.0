import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { WORK_STATE, type WorkRole, type WorkState } from './works.constants';
import { resolveTimeZone, todayInTimeZone, workStateFromAssignment } from './works.util';

/** То, что нужно знать о ведении для проверки доступа и для уведомлений. */
const WORK_ACCESS_SELECT = {
  id: true,
  projectId: true,
  project: {
    select: { title: true, clientId: true, client: { select: { name: true } } },
  },
  assignment: {
    select: {
      status: true,
      contractor: {
        select: { userId: true, companyName: true, user: { select: { name: true } } },
      },
    },
  },
} satisfies Prisma.WorkSelect;

/** Ведение глазами текущего пользователя. */
export type WorkContext = {
  workId: string;
  projectId: string;
  projectTitle: string;
  /** Текущий пользователь (User.id) и его роль в ведении. */
  userId: string;
  role: WorkRole;
  /** Имя текущего пользователя для текстов уведомлений. */
  actorName: string;
  /** User.id клиента заказа и исполнителя назначения. */
  clientUserId: string;
  contractorUserId: string;
  /** Вторая сторона, которой уходят уведомления. */
  otherUserId: string | null;
  state: WorkState;
  /** Менять ведение можно, только пока назначение принято. */
  canWrite: boolean;
  /** Сегодняшний день в часовом поясе приложения, `ГГГГ-ММ-ДД`. */
  today: string;
};

/**
 * Роль пользователя в ведении. Участников двое: клиент заказа и
 * исполнитель назначения, из которого создано ведение. Исполнитель
 * берётся именно из назначения, а не из `Project.responsibleContractorId`:
 * после смены исполнителя то поле указывает уже на другого человека.
 */
export function workRoleOf(
  clientUserId: string,
  contractorUserId: string,
  userId: string,
): WorkRole | null {
  if (clientUserId === userId) return 'client';
  if (contractorUserId === userId) return 'contractor';
  return null;
}

const READ_ONLY_MESSAGE: Record<Exclude<WorkState, 'ACTIVE'>, string> = {
  COMPLETED: 'Заказ завершён: ведение доступно только для чтения',
  TERMINATED: 'Сотрудничество расторгнуто: ведение доступно только для чтения',
};

@Injectable()
export class WorkAccessService {
  private readonly timeZone: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.timeZone = resolveTimeZone(config.get<string>('APP_TIMEZONE'));
  }

  /** Сегодняшний день в часовом поясе приложения. */
  today(now: Date = new Date()): string {
    return todayInTimeZone(this.timeZone, now);
  }

  /**
   * Проверяет, что пользователь — участник ведения.
   * 404, если ведения нет; 403, если пользователь посторонний.
   */
  async getContext(workId: string, userId: string): Promise<WorkContext> {
    const work = await this.prisma.work.findUnique({
      where: { id: workId },
      select: WORK_ACCESS_SELECT,
    });
    if (!work) throw new NotFoundException('Work not found');

    const clientUserId = work.project.clientId;
    const contractorUserId = work.assignment.contractor.userId;
    const role = workRoleOf(clientUserId, contractorUserId, userId);
    if (!role) throw new ForbiddenException('ACCESS_DENIED');

    const contractor = work.assignment.contractor;
    const actorName =
      role === 'client'
        ? work.project.client?.name?.trim() || 'Клиент'
        : contractor.companyName?.trim() || contractor.user?.name?.trim() || 'Исполнитель';

    const otherUserId = role === 'client' ? contractorUserId : clientUserId;
    const state = workStateFromAssignment(work.assignment.status);

    return {
      workId: work.id,
      projectId: work.projectId,
      projectTitle: work.project.title,
      userId,
      role,
      actorName,
      clientUserId,
      contractorUserId,
      otherUserId: otherUserId === userId ? null : otherUserId,
      state,
      canWrite: state === WORK_STATE.ACTIVE,
      today: this.today(),
    };
  }

  /** То же, плюс 409, если ведение уже только для чтения. */
  async getWritableContext(workId: string, userId: string): Promise<WorkContext> {
    const ctx = await this.getContext(workId, userId);
    if (ctx.state !== WORK_STATE.ACTIVE) {
      throw new ConflictException(READ_ONLY_MESSAGE[ctx.state]);
    }
    return ctx;
  }
}
