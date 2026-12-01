import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { AssignmentsService, ASSIGNMENT_NOTIFICATION } from './assignments.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MetricsService } from '../common/metrics/metrics.service';
import { AlertDecision } from '../notifications/dto/respond-alert.dto';

const CLIENT = 'user_client';
const CONTRACTOR_USER = 'user_contractor';
const STRANGER = 'user_stranger';

const mockPrisma = {
  project: { findUnique: jest.fn(), update: jest.fn() },
  contractor: { findUnique: jest.fn() },
  conversation: { findUnique: jest.fn() },
  projectAssignment: {
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
  },
  projectStatusHistory: { create: jest.fn() },
  $transaction: jest.fn(),
};

const mockNotifications = {
  createAlert: jest.fn(),
  createInfo: jest.fn(),
  closeAlert: jest.fn(),
};

const mockMetrics = { assignmentsTotal: { inc: jest.fn() } };

/** Назначение в том виде, в каком его читает сервис (ASSIGNMENT_WITH_PARTIES). */
function assignment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'as_1',
    status: 'PENDING',
    projectId: 'p1',
    contractorId: 'c1',
    conversationId: 'conv_1',
    notificationId: 'n1',
    project: { id: 'p1', title: 'Ремонт кухни', status: 'OPEN', clientId: CLIENT },
    contractor: {
      id: 'c1',
      userId: CONTRACTOR_USER,
      companyName: 'СтройМастер',
      user: { name: 'Алексей' },
    },
    ...overrides,
  };
}

describe('AssignmentsService', () => {
  let service: AssignmentsService;

  beforeEach(async () => {
    jest.resetAllMocks();
    // транзакция выполняет колбэк на том же мок-клиенте
    mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockPrisma));
    mockPrisma.projectAssignment.updateMany.mockResolvedValue({ count: 1 });
    mockNotifications.createAlert.mockResolvedValue({ id: 'n1' });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AssignmentsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: NotificationsService, useValue: mockNotifications },
        { provide: MetricsService, useValue: mockMetrics },
      ],
    }).compile();

    service = module.get(AssignmentsService);
  });

  describe('propose', () => {
    function arrange({
      project = { id: 'p1', title: 'Ремонт кухни', status: 'OPEN', clientId: CLIENT },
      contractor = { id: 'c1', userId: CONTRACTOR_USER },
      conversation = { id: 'conv_1' },
    }: Record<string, any> = {}) {
      mockPrisma.project.findUnique.mockResolvedValue(project);
      mockPrisma.contractor.findUnique.mockResolvedValue(contractor);
      mockPrisma.conversation.findUnique.mockResolvedValue(conversation);
      mockPrisma.projectAssignment.create.mockResolvedValue({ id: 'as_1' });
      mockPrisma.projectAssignment.update.mockResolvedValue({ id: 'as_1', status: 'PENDING' });
    }

    it('создаёт активное предложение и алерт исполнителю', async () => {
      arrange();

      await service.propose(CLIENT, 'p1', 'c1');

      expect(mockPrisma.projectAssignment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            projectId: 'p1',
            contractorId: 'c1',
            conversationId: 'conv_1',
            proposedById: CLIENT,
            status: 'PENDING',
            activeFor: 'p1',
          }),
        }),
      );
      expect(mockNotifications.createAlert).toHaveBeenCalledWith(
        CONTRACTOR_USER,
        expect.objectContaining({
          data: expect.objectContaining({
            kind: ASSIGNMENT_NOTIFICATION.OFFER,
            assignmentId: 'as_1',
            projectId: 'p1',
          }),
        }),
      );
      expect(mockPrisma.projectAssignment.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'as_1' }, data: { notificationId: 'n1' } }),
      );
    });

    it('не даёт предложить по чужому проекту', async () => {
      arrange();
      await expect(service.propose(STRANGER, 'p1', 'c1')).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.projectAssignment.create).not.toHaveBeenCalled();
    });

    it('404, если проекта нет', async () => {
      arrange({ project: null });
      await expect(service.propose(CLIENT, 'p1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it.each(['DRAFT', 'IN_PROGRESS', 'CLOSED', 'ARCHIVED'])(
      'не даёт выбрать исполнителя для проекта в статусе %s',
      async (status) => {
        arrange({ project: { id: 'p1', title: 't', status, clientId: CLIENT } });
        await expect(service.propose(CLIENT, 'p1', 'c1')).rejects.toBeInstanceOf(BadRequestException);
      },
    );

    it('требует переписку с исполнителем по этому проекту', async () => {
      arrange({ conversation: null });
      await expect(service.propose(CLIENT, 'p1', 'c1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.projectAssignment.create).not.toHaveBeenCalled();
    });

    it('409, если по проекту уже есть активное назначение', async () => {
      arrange();
      mockPrisma.projectAssignment.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }),
      );
      await expect(service.propose(CLIENT, 'p1', 'c1')).rejects.toBeInstanceOf(ConflictException);
      expect(mockNotifications.createAlert).not.toHaveBeenCalled();
    });
  });

  describe('accept', () => {
    it('назначает исполнителя и переводит проект в IN_PROGRESS', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignment());

      await service.accept(CONTRACTOR_USER, 'as_1');

      expect(mockPrisma.projectAssignment.updateMany).toHaveBeenCalledWith({
        where: { id: 'as_1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'ACCEPTED' }),
      });
      expect(mockPrisma.project.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { status: 'IN_PROGRESS', responsibleContractorId: 'c1' },
      });
      expect(mockPrisma.projectStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          projectId: 'p1',
          from: 'OPEN',
          to: 'IN_PROGRESS',
          changedById: CONTRACTOR_USER,
          contractorId: 'c1',
        }),
      });
      expect(mockNotifications.closeAlert).toHaveBeenCalledWith('n1', 'ACCEPTED');
      expect(mockNotifications.createInfo).toHaveBeenCalledWith(
        CLIENT,
        expect.objectContaining({
          data: expect.objectContaining({ kind: ASSIGNMENT_NOTIFICATION.ACCEPTED }),
        }),
      );
    });

    it('принять может только адресат предложения', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignment());
      await expect(service.accept(CLIENT, 'as_1')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.accept(STRANGER, 'as_1')).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.project.update).not.toHaveBeenCalled();
    });

    it('409 и закрытый алерт, если предложение уже обработано', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignment({ status: 'CANCELLED' }));
      await expect(service.accept(CONTRACTOR_USER, 'as_1')).rejects.toBeInstanceOf(ConflictException);
      expect(mockNotifications.closeAlert).toHaveBeenCalledWith('n1', 'REJECTED');
      expect(mockPrisma.project.update).not.toHaveBeenCalled();
    });

    it('409 и отмена предложения, если проект уже не открыт', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(
        assignment({ project: { id: 'p1', title: 't', status: 'CLOSED', clientId: CLIENT } }),
      );
      await expect(service.accept(CONTRACTOR_USER, 'as_1')).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrisma.projectAssignment.updateMany).toHaveBeenCalledWith({
        where: { id: 'as_1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'CANCELLED', activeFor: null }),
      });
      expect(mockPrisma.project.update).not.toHaveBeenCalled();
    });

    it('409 при гонке: предложение успели обработать параллельно', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignment());
      mockPrisma.projectAssignment.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.accept(CONTRACTOR_USER, 'as_1')).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrisma.project.update).not.toHaveBeenCalled();
    });
  });

  describe('decline и cancel', () => {
    it('исполнитель отклоняет: назначение неактивно, клиент уведомлён', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignment());

      await service.decline(CONTRACTOR_USER, 'as_1');

      expect(mockPrisma.projectAssignment.updateMany).toHaveBeenCalledWith({
        where: { id: 'as_1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'DECLINED', activeFor: null }),
      });
      expect(mockNotifications.closeAlert).toHaveBeenCalledWith('n1', 'REJECTED');
      expect(mockNotifications.createInfo).toHaveBeenCalledWith(CLIENT, expect.anything());
      expect(mockPrisma.project.update).not.toHaveBeenCalled();
    });

    it('клиент не может отклонить за исполнителя', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignment());
      await expect(service.decline(CLIENT, 'as_1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('клиент отзывает предложение: исполнитель уведомлён', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignment());

      await service.cancel(CLIENT, 'as_1');

      expect(mockPrisma.projectAssignment.updateMany).toHaveBeenCalledWith({
        where: { id: 'as_1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'CANCELLED', activeFor: null }),
      });
      expect(mockNotifications.createInfo).toHaveBeenCalledWith(CONTRACTOR_USER, expect.anything());
    });

    it('исполнитель не может отозвать предложение клиента', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignment());
      await expect(service.cancel(CONTRACTOR_USER, 'as_1')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('release', () => {
    const accepted = () =>
      assignment({
        status: 'ACCEPTED',
        project: { id: 'p1', title: 'Ремонт кухни', status: 'IN_PROGRESS', clientId: CLIENT },
      });

    it.each([
      ['клиент', CLIENT, CONTRACTOR_USER],
      ['исполнитель', CONTRACTOR_USER, CLIENT],
    ])('%s расторгает: проект снова OPEN, исполнитель снят, вторая сторона уведомлена', async (_who, actor, other) => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(accepted());

      await service.release(actor, 'as_1', 'Не сошлись по срокам');

      expect(mockPrisma.projectAssignment.updateMany).toHaveBeenCalledWith({
        where: { id: 'as_1', status: 'ACCEPTED' },
        data: expect.objectContaining({ status: 'RELEASED', activeFor: null }),
      });
      expect(mockPrisma.project.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { status: 'OPEN', responsibleContractorId: null },
      });
      expect(mockPrisma.projectStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          from: 'IN_PROGRESS',
          to: 'OPEN',
          changedById: actor,
          contractorId: 'c1',
          comment: 'Не сошлись по срокам',
        }),
      });
      expect(mockNotifications.createInfo).toHaveBeenCalledWith(other, expect.anything());
    });

    it('посторонний расторгнуть не может', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(accepted());
      await expect(service.release(STRANGER, 'as_1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('нельзя расторгнуть ещё не принятое назначение', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignment());
      await expect(service.release(CLIENT, 'as_1')).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('listForProject', () => {
    it('владелец видит все назначения проекта', async () => {
      mockPrisma.project.findUnique.mockResolvedValue({ id: 'p1', clientId: CLIENT });
      mockPrisma.projectAssignment.findMany.mockResolvedValue([]);

      await service.listForProject(CLIENT, 'p1');

      expect(mockPrisma.projectAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { projectId: 'p1' } }),
      );
    });

    it('остальные видят только назначения, где они исполнитель', async () => {
      mockPrisma.project.findUnique.mockResolvedValue({ id: 'p1', clientId: CLIENT });
      mockPrisma.projectAssignment.findMany.mockResolvedValue([]);

      await service.listForProject(CONTRACTOR_USER, 'p1');

      expect(mockPrisma.projectAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { projectId: 'p1', contractor: { userId: CONTRACTOR_USER } },
        }),
      );
    });
  });

  describe('ответ кнопками в уведомлении', () => {
    const event = (decision: AlertDecision, data: unknown) =>
      ({ notification: { id: 'n1', data }, userId: CONTRACTOR_USER, decision }) as any;

    it('«Принять» в алерте принимает назначение', async () => {
      const accept = jest.spyOn(service, 'accept').mockResolvedValue(null as any);
      await service.onAlertResponding(
        event(AlertDecision.ACCEPT, { kind: ASSIGNMENT_NOTIFICATION.OFFER, assignmentId: 'as_1' }),
      );
      expect(accept).toHaveBeenCalledWith(CONTRACTOR_USER, 'as_1');
    });

    it('«Отклонить» в алерте отклоняет назначение', async () => {
      const decline = jest.spyOn(service, 'decline').mockResolvedValue(null as any);
      await service.onAlertResponding(
        event(AlertDecision.REJECT, { kind: ASSIGNMENT_NOTIFICATION.OFFER, assignmentId: 'as_1' }),
      );
      expect(decline).toHaveBeenCalledWith(CONTRACTOR_USER, 'as_1');
    });

    it('чужие алерты игнорирует', async () => {
      const accept = jest.spyOn(service, 'accept');
      await service.onAlertResponding(event(AlertDecision.ACCEPT, { kind: 'SOMETHING_ELSE' }));
      await service.onAlertResponding(event(AlertDecision.ACCEPT, null));
      expect(accept).not.toHaveBeenCalled();
    });
  });
});
