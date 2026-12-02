import { ConflictException, ForbiddenException } from '@nestjs/common';
import { WorkEventsService } from './work-events.service';
import type { WorkContext } from './work-access.service';

const CLIENT = 'user_client';
const CONTRACTOR_USER = 'user_contractor';

const mockPrisma = {
  workEvent: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn() },
};
const mockAccess = { getContext: jest.fn(), getWritableContext: jest.fn() };
const mockNotifications = { createInfo: jest.fn() };
const mockMetrics = { workActionsTotal: { inc: jest.fn() } };

function ctx(overrides: Partial<WorkContext> = {}): WorkContext {
  return {
    workId: 'w1',
    projectId: 'p1',
    projectTitle: 'Ремонт кухни',
    userId: CONTRACTOR_USER,
    role: 'contractor',
    actorName: 'СтройМастер',
    clientUserId: CLIENT,
    contractorUserId: CONTRACTOR_USER,
    otherUserId: CLIENT,
    state: 'ACTIVE',
    canWrite: true,
    today: '2026-12-10',
    ...overrides,
  };
}

function eventRow(id: string, actorId: string | null, overrides: Record<string, unknown> = {}) {
  return {
    id,
    type: 'COMMENT',
    createdAt: new Date('2026-12-10T06:00:00Z'),
    text: 'Завтра привезут плитку',
    data: null,
    actorId,
    actor: actorId ? { id: actorId, name: 'Имя', avatarUrl: null } : null,
    ...overrides,
  };
}

describe('WorkEventsService', () => {
  let service: WorkEventsService;

  beforeEach(() => {
    jest.resetAllMocks();
    mockAccess.getContext.mockResolvedValue(ctx());
    mockAccess.getWritableContext.mockResolvedValue(ctx());
    service = new WorkEventsService(
      mockPrisma as any,
      mockAccess as any,
      mockNotifications as any,
      mockMetrics as any,
    );
  });

  describe('record', () => {
    it('пишет событие тем клиентом, который передали (клиентом транзакции)', () => {
      const tx = { workEvent: { create: jest.fn().mockReturnValue('query') } };

      const result = service.record(tx as any, {
        workId: 'w1',
        actorId: CLIENT,
        type: 'STAGE_ADDED',
        data: { stageId: 's1', title: 'Электрика' },
      });

      expect(result).toBe('query');
      expect(tx.workEvent.create).toHaveBeenCalledWith({
        data: {
          workId: 'w1',
          actorId: CLIENT,
          type: 'STAGE_ADDED',
          text: null,
          data: { stageId: 's1', title: 'Электрика' },
        },
        select: { id: true },
      });
      expect(mockPrisma.workEvent.create).not.toHaveBeenCalled();
    });

    it('без снимка поле data не передаётся', () => {
      const tx = { workEvent: { create: jest.fn() } };
      service.record(tx as any, { workId: 'w1', actorId: CLIENT, type: 'STAGES_REORDERED' });
      expect(tx.workEvent.create.mock.calls[0][0].data).not.toHaveProperty('data');
    });
  });

  describe('feed', () => {
    it('отдаёт ленту только участнику', async () => {
      mockAccess.getContext.mockRejectedValue(new ForbiddenException('ACCESS_DENIED'));

      await expect(service.feed('user_stranger', 'w1', {})).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.workEvent.findMany).not.toHaveBeenCalled();
    });

    it('новые события сверху, роль автора определяется по участникам', async () => {
      mockPrisma.workEvent.findMany.mockResolvedValue([
        eventRow('e3', CONTRACTOR_USER),
        eventRow('e2', CLIENT),
        eventRow('e1', null),
      ]);

      const result = await service.feed(CLIENT, 'w1', {});

      const args = mockPrisma.workEvent.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ workId: 'w1' });
      expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
      expect(result.items.map((e) => [e.id, e.actorRole])).toEqual([
        ['e3', 'contractor'],
        ['e2', 'client'],
        ['e1', null],
      ]);
      expect(result.nextCursor).toBeNull();
    });

    it('автор отдаётся только публичными полями', async () => {
      mockPrisma.workEvent.findMany.mockResolvedValue([]);
      await service.feed(CLIENT, 'w1', {});

      const select = mockPrisma.workEvent.findMany.mock.calls[0][0].select;
      expect(select.actor).toEqual({ select: { id: true, name: true, avatarUrl: true } });
    });

    it('страница: берётся на одно событие больше, чтобы узнать о продолжении', async () => {
      mockPrisma.workEvent.findMany.mockResolvedValue([
        eventRow('e5', CLIENT),
        eventRow('e4', CLIENT),
        eventRow('e3', CLIENT),
      ]);

      const result = await service.feed(CLIENT, 'w1', { limit: 2 });

      expect(mockPrisma.workEvent.findMany.mock.calls[0][0].take).toBe(3);
      expect(result.items.map((e) => e.id)).toEqual(['e5', 'e4']);
      expect(result.nextCursor).toBe('e4');
    });

    it('следующая страница начинается после курсора', async () => {
      mockPrisma.workEvent.findMany.mockResolvedValue([]);
      await service.feed(CLIENT, 'w1', { cursor: 'e4' });

      expect(mockPrisma.workEvent.findMany.mock.calls[0][0]).toMatchObject({
        cursor: { id: 'e4' },
        skip: 1,
      });
    });
  });

  describe('addComment', () => {
    beforeEach(() => {
      mockPrisma.workEvent.findFirst.mockResolvedValue(null);
      mockPrisma.workEvent.create.mockResolvedValue(eventRow('e9', CONTRACTOR_USER));
    });

    it('409, если ведение только для чтения', async () => {
      mockAccess.getWritableContext.mockRejectedValue(new ConflictException('только чтение'));

      await expect(service.addComment(CLIENT, 'w1', 'Текст')).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrisma.workEvent.create).not.toHaveBeenCalled();
    });

    it('сохраняет комментарий и уведомляет вторую сторону', async () => {
      const result = await service.addComment(CONTRACTOR_USER, 'w1', 'Завтра привезут плитку');

      expect(mockPrisma.workEvent.create.mock.calls[0][0].data).toEqual({
        workId: 'w1',
        actorId: CONTRACTOR_USER,
        type: 'COMMENT',
        text: 'Завтра привезут плитку',
      });
      expect(mockNotifications.createInfo).toHaveBeenCalledWith(
        CLIENT,
        expect.objectContaining({
          message: expect.stringContaining('Завтра привезут плитку'),
          data: { kind: 'WORK_COMMENT', workId: 'w1', projectId: 'p1' },
        }),
      );
      expect(mockMetrics.workActionsTotal.inc).toHaveBeenCalledWith({
        action: 'comment_added',
        role: 'contractor',
      });
      expect(result).toMatchObject({ id: 'e9', type: 'COMMENT', actorRole: 'contractor' });
    });

    it('комментарии подряд от одного автора дают одно уведомление', async () => {
      mockPrisma.workEvent.findFirst.mockResolvedValue({ id: 'e8' });

      await service.addComment(CONTRACTOR_USER, 'w1', 'И ещё вопрос');

      expect(mockPrisma.workEvent.create).toHaveBeenCalled();
      expect(mockNotifications.createInfo).not.toHaveBeenCalled();
      // ищем недавний комментарий именно этого автора в этом ведении
      expect(mockPrisma.workEvent.findFirst.mock.calls[0][0].where).toMatchObject({
        workId: 'w1',
        actorId: CONTRACTOR_USER,
        type: 'COMMENT',
      });
    });

    it('длинный текст в уведомлении обрезается', async () => {
      await service.addComment(CONTRACTOR_USER, 'w1', 'я'.repeat(500));

      const message: string = mockNotifications.createInfo.mock.calls[0][1].message;
      expect(message.endsWith('…')).toBe(true);
      expect(message.length).toBeLessThan(250);
    });
  });

  describe('notify', () => {
    it('в данных уведомления есть ведение и заказ и нет переписки', async () => {
      await service.notify(ctx(), 'WORK_STAGE_STATUS', {
        title: 'Этап завершён',
        message: 'Этап «Электрика»: завершён',
        data: { stageId: 's1' },
      });

      const data = mockNotifications.createInfo.mock.calls[0][1].data;
      expect(data).toEqual({ stageId: 's1', kind: 'WORK_STAGE_STATUS', workId: 'w1', projectId: 'p1' });
      // по conversationId веб открыл бы чат, а не ведение
      expect(data).not.toHaveProperty('conversationId');
    });

    it('сбой уведомления не прерывает действие', async () => {
      mockNotifications.createInfo.mockRejectedValue(new Error('db down'));

      await expect(
        service.notify(ctx(), 'WORK_CREATED', { title: 't', message: 'm' }),
      ).resolves.toBeUndefined();
    });

    it('не уведомляет, если второй стороны нет', async () => {
      await service.notify(ctx({ otherUserId: null }), 'WORK_CREATED', { title: 't', message: 'm' });
      expect(mockNotifications.createInfo).not.toHaveBeenCalled();
    });
  });
});
