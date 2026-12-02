import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  AssignmentStatus,
  NotificationStatus,
  Prisma,
  ProjectStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ALERT_RESPONDING_EVENT } from '../notifications/notification.events';
import type { AlertRespondingEvent } from '../notifications/notification.events';
import { AlertDecision } from '../notifications/dto/respond-alert.dto';
import { MetricsService } from '../common/metrics/metrics.service';
import { PrismaCodes } from '../common/prisma-codes';
import { PUBLIC_USER_SELECT } from '../common/selects';

/** Значения `Notification.data.kind` для уведомлений о назначениях. */
export const ASSIGNMENT_NOTIFICATION = {
  OFFER: 'ASSIGNMENT_OFFER',
  ACCEPTED: 'ASSIGNMENT_ACCEPTED',
  DECLINED: 'ASSIGNMENT_DECLINED',
  CANCELLED: 'ASSIGNMENT_CANCELLED',
  RELEASED: 'ASSIGNMENT_RELEASED',
} as const;

/** Статусы заказа, в которых клиент может выбирать исполнителя. */
const ASSIGNABLE_PROJECT_STATUSES: ProjectStatus[] = [
  ProjectStatus.OPEN,
  ProjectStatus.IN_TALK,
];

const ASSIGNMENT_SELECT = {
  id: true,
  status: true,
  projectId: true,
  contractorId: true,
  conversationId: true,
  createdAt: true,
  decidedAt: true,
  releasedAt: true,
  // создано ли по назначению ведение работ (src/works)
  work: { select: { id: true } },
  contractor: {
    select: {
      id: true,
      companyName: true,
      user: { select: PUBLIC_USER_SELECT },
    },
  },
} satisfies Prisma.ProjectAssignmentSelect;

/** Назначение вместе с тем, что нужно для проверок доступа и уведомлений. */
const ASSIGNMENT_WITH_PARTIES = {
  id: true,
  status: true,
  projectId: true,
  contractorId: true,
  conversationId: true,
  notificationId: true,
  project: {
    select: { id: true, title: true, status: true, clientId: true },
  },
  contractor: {
    select: { id: true, userId: true, companyName: true, user: { select: { name: true } } },
  },
} satisfies Prisma.ProjectAssignmentSelect;

type AssignmentWithParties = Prisma.ProjectAssignmentGetPayload<{
  select: typeof ASSIGNMENT_WITH_PARTIES;
}>;

@Injectable()
export class AssignmentsService {
  private readonly logger = new Logger(AssignmentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly metrics: MetricsService,
  ) {}

  // ---------------------------------------------------------------- чтение

  /**
   * Назначения по проекту. Клиент проекта видит все, исполнитель — только свои.
   */
  async listForProject(userId: string, projectId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, clientId: true },
    });
    if (!project) throw new NotFoundException('Project not found');

    const where: Prisma.ProjectAssignmentWhereInput = { projectId };
    if (project.clientId !== userId) {
      // не владелец: только назначения, где пользователь — исполнитель
      where.contractor = { userId };
    }

    return this.prisma.projectAssignment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: ASSIGNMENT_SELECT,
    });
  }

  async getOne(userId: string, assignmentId: string) {
    const a = await this.loadWithParties(assignmentId);
    this.assertParticipant(a, userId);
    return this.prisma.projectAssignment.findUnique({
      where: { id: assignmentId },
      select: ASSIGNMENT_SELECT,
    });
  }

  // -------------------------------------------------------------- действия

  /**
   * Клиент предлагает исполнителю взять проект.
   * Нужна переписка с этим исполнителем по этому проекту, а сам проект
   * должен быть открыт. Активное назначение на проект может быть одно.
   */
  async propose(clientUserId: string, projectId: string, contractorId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, title: true, status: true, clientId: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    if (project.clientId !== clientUserId) {
      throw new ForbiddenException('You are not the owner of this project');
    }
    if (!ASSIGNABLE_PROJECT_STATUSES.includes(project.status)) {
      throw new BadRequestException('Выбрать исполнителя можно только для открытого проекта');
    }

    const contractor = await this.prisma.contractor.findUnique({
      where: { id: contractorId },
      select: { id: true, userId: true },
    });
    if (!contractor) throw new NotFoundException('Contractor not found');
    if (contractor.userId === clientUserId) {
      throw new BadRequestException('Нельзя выбрать исполнителем себя');
    }

    const conversation = await this.prisma.conversation.findUnique({
      where: {
        projectId_clientId_contractorId: {
          projectId,
          clientId: clientUserId,
          contractorId,
        },
      },
      select: { id: true },
    });
    if (!conversation) {
      throw new BadRequestException('Сначала свяжитесь с исполнителем по этому проекту');
    }

    let assignmentId: string;
    try {
      const created = await this.prisma.projectAssignment.create({
        data: {
          projectId,
          contractorId,
          conversationId: conversation.id,
          proposedById: clientUserId,
          status: AssignmentStatus.PENDING,
          activeFor: projectId, // уникально: второе активное назначение не создастся
        },
        select: { id: true },
      });
      assignmentId = created.id;
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === PrismaCodes.UNIQUE_VIOLATION
      ) {
        throw new ConflictException(
          'По этому проекту уже есть предложение исполнителю или исполнитель выбран',
        );
      }
      throw e;
    }

    const alert = await this.notifications.createAlert(contractor.userId, {
      title: 'Вас выбрали исполнителем',
      message: `Клиент предлагает вам стать исполнителем проекта «${project.title}»`,
      data: {
        kind: ASSIGNMENT_NOTIFICATION.OFFER,
        assignmentId,
        projectId,
        conversationId: conversation.id,
      },
    });

    this.metrics.assignmentsTotal.inc({ action: 'proposed' });

    return this.prisma.projectAssignment.update({
      where: { id: assignmentId },
      data: { notificationId: alert.id },
      select: ASSIGNMENT_SELECT,
    });
  }

  /**
   * Исполнитель принимает предложение: он становится исполнителем проекта,
   * проект переходит в IN_PROGRESS.
   */
  async accept(userId: string, assignmentId: string) {
    const a = await this.loadWithParties(assignmentId);
    this.assertContractor(a, userId);
    await this.assertPending(a);

    if (!ASSIGNABLE_PROJECT_STATUSES.includes(a.project.status)) {
      // проект закрыли, архивировали или убрали в черновик, пока предложение ждало ответа
      await this.expire(a);
      throw new ConflictException('Проект больше не открыт, предложение неактуально');
    }

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.projectAssignment.updateMany({
        where: { id: a.id, status: AssignmentStatus.PENDING },
        data: { status: AssignmentStatus.ACCEPTED, decidedAt: new Date() },
      });
      if (updated.count !== 1) {
        throw new ConflictException('Предложение уже обработано');
      }

      await tx.project.update({
        where: { id: a.projectId },
        data: {
          status: ProjectStatus.IN_PROGRESS,
          responsibleContractorId: a.contractorId,
        },
      });

      await tx.projectStatusHistory.create({
        data: {
          projectId: a.projectId,
          from: a.project.status,
          to: ProjectStatus.IN_PROGRESS,
          changedById: userId,
          contractorId: a.contractorId,
          comment: 'Исполнитель принял предложение',
        },
      });
    });

    if (a.notificationId) {
      await this.notifications.closeAlert(a.notificationId, NotificationStatus.ACCEPTED);
    }
    await this.notifications.createInfo(a.project.clientId, {
      title: 'Исполнитель принял предложение',
      message: `${this.contractorName(a)} теперь исполнитель проекта «${a.project.title}»`,
      data: this.notificationData(ASSIGNMENT_NOTIFICATION.ACCEPTED, a),
    });

    this.metrics.assignmentsTotal.inc({ action: 'accepted' });
    return this.getOne(userId, assignmentId);
  }

  /** Исполнитель отклоняет предложение. Проект остаётся открытым. */
  async decline(userId: string, assignmentId: string) {
    const a = await this.loadWithParties(assignmentId);
    this.assertContractor(a, userId);
    await this.assertPending(a);

    await this.closePending(a.id, AssignmentStatus.DECLINED);

    if (a.notificationId) {
      await this.notifications.closeAlert(a.notificationId, NotificationStatus.REJECTED);
    }
    await this.notifications.createInfo(a.project.clientId, {
      title: 'Исполнитель отклонил предложение',
      message: `${this.contractorName(a)} отказался от проекта «${a.project.title}»`,
      data: this.notificationData(ASSIGNMENT_NOTIFICATION.DECLINED, a),
    });

    this.metrics.assignmentsTotal.inc({ action: 'declined' });
    return this.getOne(userId, assignmentId);
  }

  /** Клиент отзывает предложение, пока исполнитель не ответил. */
  async cancel(userId: string, assignmentId: string) {
    const a = await this.loadWithParties(assignmentId);
    this.assertClient(a, userId);
    await this.assertPending(a);

    await this.closePending(a.id, AssignmentStatus.CANCELLED);

    if (a.notificationId) {
      await this.notifications.closeAlert(a.notificationId, NotificationStatus.REJECTED);
    }
    await this.notifications.createInfo(a.contractor.userId, {
      title: 'Предложение отозвано',
      message: `Клиент отозвал предложение по проекту «${a.project.title}»`,
      data: this.notificationData(ASSIGNMENT_NOTIFICATION.CANCELLED, a),
    });

    this.metrics.assignmentsTotal.inc({ action: 'cancelled' });
    return this.getOne(userId, assignmentId);
  }

  /**
   * Любая из сторон расторгает сотрудничество после принятия.
   * Проект возвращается в OPEN, исполнитель снимается.
   */
  async release(userId: string, assignmentId: string, reason?: string) {
    const a = await this.loadWithParties(assignmentId);
    this.assertParticipant(a, userId);

    if (a.status !== AssignmentStatus.ACCEPTED) {
      throw new BadRequestException('Расторгнуть можно только принятое назначение');
    }
    if (a.project.status !== ProjectStatus.IN_PROGRESS) {
      throw new BadRequestException('Проект уже не в работе');
    }

    const comment = reason?.trim() || 'Сотрудничество расторгнуто';

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.projectAssignment.updateMany({
        where: { id: a.id, status: AssignmentStatus.ACCEPTED },
        data: {
          status: AssignmentStatus.RELEASED,
          activeFor: null,
          releasedAt: new Date(),
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException('Назначение уже изменено');
      }

      await tx.project.update({
        where: { id: a.projectId },
        data: { status: ProjectStatus.OPEN, responsibleContractorId: null },
      });

      await tx.projectStatusHistory.create({
        data: {
          projectId: a.projectId,
          from: ProjectStatus.IN_PROGRESS,
          to: ProjectStatus.OPEN,
          changedById: userId,
          contractorId: a.contractorId,
          comment,
        },
      });
    });

    const byClient = a.project.clientId === userId;
    await this.notifications.createInfo(byClient ? a.contractor.userId : a.project.clientId, {
      title: 'Сотрудничество расторгнуто',
      message: byClient
        ? `Клиент расторг сотрудничество по проекту «${a.project.title}»`
        : `${this.contractorName(a)} расторг сотрудничество по проекту «${a.project.title}»`,
      data: this.notificationData(ASSIGNMENT_NOTIFICATION.RELEASED, a),
    });

    this.metrics.assignmentsTotal.inc({ action: 'released' });
    return this.getOne(userId, assignmentId);
  }

  // ------------------------------------------- ответ через кнопки в алерте

  /**
   * Исполнитель нажал «Принять / Отклонить» прямо в уведомлении
   * (POST /notification/:id/respond). suppressErrors: false — чтобы ошибка
   * дошла до клиента и уведомление не было помечено обработанным.
   */
  @OnEvent(ALERT_RESPONDING_EVENT, { suppressErrors: false })
  async onAlertResponding(event: AlertRespondingEvent) {
    const data = event.notification.data as
      | { kind?: string; assignmentId?: string }
      | null;
    if (data?.kind !== ASSIGNMENT_NOTIFICATION.OFFER || !data.assignmentId) return;

    if (event.decision === AlertDecision.ACCEPT) {
      await this.accept(event.userId, data.assignmentId);
    } else {
      await this.decline(event.userId, data.assignmentId);
    }
  }

  // ------------------------------------------------------------ внутреннее

  private async loadWithParties(assignmentId: string): Promise<AssignmentWithParties> {
    const a = await this.prisma.projectAssignment.findUnique({
      where: { id: assignmentId },
      select: ASSIGNMENT_WITH_PARTIES,
    });
    if (!a) throw new NotFoundException('Assignment not found');
    return a;
  }

  private assertClient(a: AssignmentWithParties, userId: string) {
    if (a.project.clientId !== userId) {
      throw new ForbiddenException('You are not the owner of this project');
    }
  }

  private assertContractor(a: AssignmentWithParties, userId: string) {
    if (a.contractor.userId !== userId) {
      throw new ForbiddenException('Это предложение адресовано другому исполнителю');
    }
  }

  private assertParticipant(a: AssignmentWithParties, userId: string) {
    if (a.project.clientId !== userId && a.contractor.userId !== userId) {
      throw new ForbiddenException('ACCESS_DENIED');
    }
  }

  /** Предложение ещё ждёт ответа? Если нет, заодно закрываем устаревший алерт. */
  private async assertPending(a: AssignmentWithParties) {
    if (a.status === AssignmentStatus.PENDING) return;
    if (a.notificationId) {
      await this.notifications.closeAlert(a.notificationId, NotificationStatus.REJECTED);
    }
    throw new ConflictException('Предложение уже обработано');
  }

  /** PENDING → DECLINED / CANCELLED с защитой от гонки. */
  private async closePending(
    assignmentId: string,
    status: 'DECLINED' | 'CANCELLED',
  ) {
    const updated = await this.prisma.projectAssignment.updateMany({
      where: { id: assignmentId, status: AssignmentStatus.PENDING },
      data: { status, activeFor: null, decidedAt: new Date() },
    });
    if (updated.count !== 1) {
      throw new ConflictException('Предложение уже обработано');
    }
  }

  /** Предложение потеряло смысл: проект закрыт или скрыт. */
  private async expire(a: AssignmentWithParties) {
    await this.prisma.projectAssignment.updateMany({
      where: { id: a.id, status: AssignmentStatus.PENDING },
      data: { status: AssignmentStatus.CANCELLED, activeFor: null, decidedAt: new Date() },
    });
    if (a.notificationId) {
      await this.notifications.closeAlert(a.notificationId, NotificationStatus.REJECTED);
    }
    this.logger.warn(`Assignment ${a.id} expired: project ${a.projectId} is ${a.project.status}`);
  }

  private contractorName(a: AssignmentWithParties): string {
    return a.contractor.companyName?.trim() || a.contractor.user?.name?.trim() || 'Исполнитель';
  }

  private notificationData(kind: string, a: AssignmentWithParties) {
    return {
      kind,
      assignmentId: a.id,
      projectId: a.projectId,
      conversationId: a.conversationId,
    };
  }
}
