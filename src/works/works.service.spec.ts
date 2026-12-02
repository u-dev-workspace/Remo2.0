import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { WorksService } from './works.service';
import type { WorkContext } from './work-access.service';

const CLIENT = 'user_client';
const CONTRACTOR_USER = 'user_contractor';
const STRANGER = 'user_stranger';
const TODAY = '2026-12-10';

const mockPrisma = {
  projectAssignment: { findUnique: jest.fn() },
  work: {
    create: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    update: jest.fn(),
  },
  workStage: {
    aggregate: jest.fn(),
    create: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    delete: jest.fn(),
  },
  workTask: {
    aggregate: jest.fn(),
    create: jest.fn(),
    findFirst: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  $transaction: jest.fn(),
};

const mockAccess = {
  getContext: jest.fn(),
  getWritableContext: jest.fn(),
  today: jest.fn(),
};

const mockEvents = { record: jest.fn(), notify: jest.fn(), count: jest.fn() };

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
    today: TODAY,
    ...overrides,
  };
}

const date = (ymd: string | null) => (ymd ? new Date(`${ymd}T00:00:00.000Z`) : null);

/** Этап в том виде, в каком его читает сервис для страницы ведения. */
function stageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 's1',
    title: 'Электрика',
    sortOrder: 0,
    status: 'PLANNED',
    plannedStartAt: null,
    plannedEndAt: null,
    startedAt: null,
    completedAt: null,
    tasks: [],
    _count: { reports: 0 },
    ...overrides,
  };
}

function workRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'w1',
    createdAt: new Date('2026-12-01T06:00:00Z'),
    updatedAt: new Date('2026-12-01T06:00:00Z'),
    address: 'Алматы, ул. Абая, 10, кв. 5',
    plannedStartAt: date('2026-12-05'),
    plannedEndAt: date('2027-02-01'),
    agreedAmount: 3_500_000,
    project: {
      id: 'p1',
      title: 'Ремонт кухни',
      status: 'IN_PROGRESS',
      clientId: CLIENT,
      client: { id: CLIENT, name: 'Айгуль', avatarUrl: null },
    },
    assignment: {
      id: 'as_1',
      status: 'ACCEPTED',
      conversationId: 'conv_1',
      contractor: {
        id: 'c1',
        companyName: 'СтройМастер',
        user: { id: CONTRACTOR_USER, name: 'Алексей', avatarUrl: null },
      },
    },
    stages: [],
    _count: { reports: 0 },
    ...overrides,
  };
}

/** Назначение в том виде, в каком его читает `create`. */
function assignmentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'as_1',
    status: 'ACCEPTED',
    projectId: 'p1',
    work: null,
    project: {
      clientId: CLIENT,
      services: [
        { service: { name: 'Электрика' } },
        { service: { name: 'Сантехника' } },
      ],
    },
    contractor: { userId: CONTRACTOR_USER },
    ...overrides,
  };
}

describe('WorksService', () => {
  let service: WorksService;

  beforeEach(() => {
    jest.resetAllMocks();
    // транзакция: колбэк выполняется на том же мок-клиенте, массив — как есть
    mockPrisma.$transaction.mockImplementation(async (arg: any) =>
      typeof arg === 'function' ? arg(mockPrisma) : Promise.all(arg),
    );
    mockAccess.today.mockReturnValue(TODAY);
    mockAccess.getContext.mockResolvedValue(ctx());
    mockAccess.getWritableContext.mockResolvedValue(ctx());
    mockPrisma.work.findUnique.mockResolvedValue(workRow());
    service = new WorksService(mockPrisma as any, mockAccess as any, mockEvents as any);
  });

  /* ───────── создание ───────── */

  describe('create', () => {
    const dto = { assignmentId: 'as_1', address: 'Алматы, ул. Абая, 10, кв. 5' };

    beforeEach(() => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignmentRow());
      mockPrisma.work.create.mockResolvedValue({ id: 'w1' });
    });

    it('404, если назначения нет', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(null);
      await expect(service.create(CLIENT, dto)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('403 постороннему: ведение не создаётся', async () => {
      await expect(service.create(STRANGER, dto)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.work.create).not.toHaveBeenCalled();
    });

    it.each(['PENDING', 'DECLINED', 'CANCELLED', 'RELEASED', 'COMPLETED'])(
      '409, если назначение в статусе %s',
      async (status) => {
        mockPrisma.projectAssignment.findUnique.mockResolvedValue(assignmentRow({ status }));
        await expect(service.create(CLIENT, dto)).rejects.toBeInstanceOf(ConflictException);
        expect(mockPrisma.work.create).not.toHaveBeenCalled();
      },
    );

    it('409, если ведение по назначению уже есть', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(
        assignmentRow({ work: { id: 'w0' } }),
      );
      await expect(service.create(CLIENT, dto)).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrisma.work.create).not.toHaveBeenCalled();
    });

    it('409, если второе ведение создаётся одновременно (уникальность в базе)', async () => {
      mockPrisma.work.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      await expect(service.create(CLIENT, dto)).rejects.toBeInstanceOf(ConflictException);
    });

    it('400, если дата начала позже даты окончания', async () => {
      await expect(
        service.create(CLIENT, { ...dto, plannedStartAt: '2027-02-01', plannedEndAt: '2026-12-05' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('создаёт ведение с этапами из услуг заказа и первым событием', async () => {
      await service.create(CLIENT, {
        ...dto,
        plannedStartAt: '2026-12-05',
        plannedEndAt: '2027-02-01',
        agreedAmount: 3_500_000,
      });

      const data = mockPrisma.work.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        projectId: 'p1',
        assignmentId: 'as_1',
        address: dto.address,
        agreedAmount: 3_500_000,
        createdById: CLIENT,
      });
      // календарные даты пишутся полночью UTC
      expect(data.plannedStartAt.toISOString()).toBe('2026-12-05T00:00:00.000Z');
      expect(data.plannedEndAt.toISOString()).toBe('2027-02-01T00:00:00.000Z');
      expect(data.stages.create).toEqual([
        { title: 'Электрика', sortOrder: 0 },
        { title: 'Сантехника', sortOrder: 1 },
      ]);
      expect(data.events.create).toMatchObject({
        actorId: CLIENT,
        type: 'WORK_CREATED',
        data: { stagesFromTemplate: 2 },
      });
    });

    it('в шаблоне нет пустых и повторяющихся названий', async () => {
      mockPrisma.projectAssignment.findUnique.mockResolvedValue(
        assignmentRow({
          project: {
            clientId: CLIENT,
            services: [
              { service: { name: ' Электрика ' } },
              { service: { name: 'Электрика' } },
              { service: { name: '   ' } },
              { service: null },
              { service: { name: 'Отделка' } },
            ],
          },
        }),
      );
      await service.create(CLIENT, dto);

      expect(mockPrisma.work.create.mock.calls[0][0].data.stages.create).toEqual([
        { title: 'Электрика', sortOrder: 0 },
        { title: 'Отделка', sortOrder: 1 },
      ]);
    });

    it('без шаблона этапы не создаются', async () => {
      await service.create(CLIENT, { ...dto, useServiceTemplate: false });
      expect(mockPrisma.work.create.mock.calls[0][0].data.stages.create).toEqual([]);
    });

    it('исполнитель тоже может создать ведение', async () => {
      await service.create(CONTRACTOR_USER, dto);
      expect(mockPrisma.work.create).toHaveBeenCalled();
    });

    it('сообщает второй стороне и возвращает ведение', async () => {
      const result = await service.create(CONTRACTOR_USER, dto);

      expect(mockEvents.notify).toHaveBeenCalledWith(
        expect.objectContaining({ workId: 'w1' }),
        'WORK_CREATED',
        expect.objectContaining({ title: expect.any(String), message: expect.any(String) }),
      );
      expect(mockEvents.count).toHaveBeenCalledWith('work_created', 'contractor');
      expect(result).toMatchObject({ id: 'w1', state: 'ACTIVE', canWrite: true });
    });
  });

  /* ───────── чтение ───────── */

  describe('list', () => {
    it('выбирает только ведения, где пользователь клиент заказа или исполнитель назначения', async () => {
      mockPrisma.work.findMany.mockResolvedValue([]);
      await service.list(CONTRACTOR_USER, { projectId: 'p1' });

      expect(mockPrisma.work.findMany.mock.calls[0][0].where).toEqual({
        OR: [
          { project: { clientId: CONTRACTOR_USER } },
          { assignment: { contractor: { userId: CONTRACTOR_USER } } },
        ],
        projectId: 'p1',
      });
    });

    it('считает прогресс, просрочку и роль для каждого ведения', async () => {
      mockPrisma.work.findMany.mockResolvedValue([
        workRow({
          stages: [
            { status: 'DONE', plannedEndAt: date('2026-12-01') },
            { status: 'IN_PROGRESS', plannedEndAt: date('2026-12-08') },
            { status: 'PLANNED', plannedEndAt: date('2026-12-20') },
          ],
          _count: { reports: 4 },
        }),
      ]);

      const [item] = await service.list(CLIENT, {});
      expect(item).toMatchObject({
        id: 'w1',
        viewerRole: 'client',
        state: 'ACTIVE',
        plannedStartAt: '2026-12-05',
        plannedEndAt: '2027-02-01',
        progress: { stagesTotal: 3, stagesDone: 1, percent: 33 },
        overdueStagesCount: 1,
        isOverdue: true,
        reportsCount: 4,
      });
      // этапы в списке не отдаются, только итоги
      expect(item).not.toHaveProperty('stages');
    });
  });

  describe('getOne', () => {
    it('отдаёт ведение участнику и считает просмотр', async () => {
      mockAccess.getContext.mockResolvedValue(ctx({ userId: CLIENT, role: 'client' }));
      mockPrisma.work.findUnique.mockResolvedValue(
        workRow({
          stages: [
            stageRow({
              status: 'IN_PROGRESS',
              plannedEndAt: date('2026-12-07'),
              tasks: [
                { id: 't1', title: 'Штробление', sortOrder: 0, isDone: true, doneAt: new Date() },
                { id: 't2', title: 'Прокладка кабеля', sortOrder: 1, isDone: false, doneAt: null },
              ],
              _count: { reports: 2 },
            }),
          ],
        }),
      );

      const result = await service.getOne(CLIENT, 'w1');

      expect(mockAccess.getContext).toHaveBeenCalledWith('w1', CLIENT);
      expect(mockEvents.count).toHaveBeenCalledWith('viewed', 'client');
      expect(result).toMatchObject({
        viewerRole: 'client',
        today: TODAY,
        project: { id: 'p1', title: 'Ремонт кухни', status: 'IN_PROGRESS' },
        assignment: { id: 'as_1', status: 'ACCEPTED', conversationId: 'conv_1' },
        client: { id: CLIENT, name: 'Айгуль' },
        contractor: { id: 'c1', companyName: 'СтройМастер' },
      });
      expect(result.stages[0]).toMatchObject({
        id: 's1',
        plannedEndAt: '2026-12-07',
        isOverdue: true,
        overdueDays: 3,
        reportsCount: 2,
        tasksTotal: 2,
        tasksDone: 1,
      });
    });

    it('не отдаёт служебное поле clientId заказа', async () => {
      const result = await service.getOne(CLIENT, 'w1');
      expect(result.project).toEqual({ id: 'p1', title: 'Ремонт кухни', status: 'IN_PROGRESS' });
    });

    it('у завершённого ведения просрочка не показывается', async () => {
      mockAccess.getContext.mockResolvedValue(ctx({ state: 'COMPLETED', canWrite: false }));
      mockPrisma.work.findUnique.mockResolvedValue(
        workRow({ stages: [stageRow({ status: 'PLANNED', plannedEndAt: date('2026-11-01') })] }),
      );

      const result = await service.getOne(CLIENT, 'w1');
      expect(result).toMatchObject({ state: 'COMPLETED', canWrite: false, isOverdue: false });
      expect(result.stages[0].isOverdue).toBe(false);
    });

    it('отказ в доступе не доходит до чтения ведения', async () => {
      mockAccess.getContext.mockRejectedValue(new ForbiddenException('ACCESS_DENIED'));
      await expect(service.getOne(STRANGER, 'w1')).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.work.findUnique).not.toHaveBeenCalled();
      expect(mockEvents.count).not.toHaveBeenCalled();
    });
  });

  /* ───────── только для чтения ───────── */

  describe('ведение только для чтения', () => {
    const mutations: Array<[string, (s: WorksService) => Promise<unknown>]> = [
      ['update', (s) => s.update(CLIENT, 'w1', { address: 'Новый адрес' })],
      ['addStage', (s) => s.addStage(CLIENT, 'w1', { title: 'Отделка' })],
      ['updateStage', (s) => s.updateStage(CLIENT, 'w1', 's1', { title: 'Отделка' })],
      ['setStageStatus', (s) => s.setStageStatus(CLIENT, 'w1', 's1', 'DONE')],
      ['reorderStages', (s) => s.reorderStages(CLIENT, 'w1', { stageIds: ['s1'] })],
      ['removeStage', (s) => s.removeStage(CLIENT, 'w1', 's1')],
      ['addTask', (s) => s.addTask(CLIENT, 'w1', 's1', { title: 'Задача' })],
      ['updateTask', (s) => s.updateTask(CLIENT, 'w1', 't1', { isDone: true })],
      ['removeTask', (s) => s.removeTask(CLIENT, 'w1', 't1')],
    ];

    it.each(mutations)('%s: 409 и ни одной записи в базу', async (_name, run) => {
      mockAccess.getWritableContext.mockRejectedValue(
        new ConflictException('Заказ завершён: ведение доступно только для чтения'),
      );

      await expect(run(service)).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockEvents.record).not.toHaveBeenCalled();
    });
  });

  /* ───────── паспорт ───────── */

  describe('update', () => {
    beforeEach(() => {
      mockPrisma.work.findUniqueOrThrow.mockResolvedValue({
        address: 'Алматы, ул. Абая, 10, кв. 5',
        plannedStartAt: date('2026-12-05'),
        plannedEndAt: date('2027-02-01'),
        agreedAmount: 3_500_000,
      });
    });

    it('пишет изменение, событие с «было/стало» и уведомление', async () => {
      await service.update(CONTRACTOR_USER, 'w1', { agreedAmount: 3_800_000, plannedEndAt: '2027-02-15' });

      const data = mockPrisma.work.update.mock.calls[0][0].data;
      expect(data.agreedAmount).toBe(3_800_000);
      expect(data.plannedEndAt.toISOString()).toBe('2027-02-15T00:00:00.000Z');
      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          type: 'WORK_UPDATED',
          actorId: CONTRACTOR_USER,
          data: {
            changes: {
              agreedAmount: { from: 3_500_000, to: 3_800_000 },
              plannedEndAt: { from: '2027-02-01', to: '2027-02-15' },
            },
          },
        }),
      );
      expect(mockEvents.notify).toHaveBeenCalledWith(
        expect.anything(),
        'WORK_UPDATED',
        expect.objectContaining({ message: expect.stringContaining('сумма') }),
      );
    });

    it('null очищает дату и сумму', async () => {
      await service.update(CLIENT, 'w1', { plannedStartAt: null, agreedAmount: null });

      const data = mockPrisma.work.update.mock.calls[0][0].data;
      expect(data.plannedStartAt).toBeNull();
      expect(data.agreedAmount).toBeNull();
    });

    it('ничего не пишет, если значения не изменились', async () => {
      await service.update(CLIENT, 'w1', { address: 'Алматы, ул. Абая, 10, кв. 5', agreedAmount: 3_500_000 });

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockEvents.record).not.toHaveBeenCalled();
      expect(mockEvents.notify).not.toHaveBeenCalled();
    });

    it('400, если новая дата начала позже сохранённой даты окончания', async () => {
      await expect(
        service.update(CLIENT, 'w1', { plannedStartAt: '2027-03-01' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });

  /* ───────── этапы ───────── */

  describe('этапы', () => {
    beforeEach(() => {
      mockPrisma.workStage.aggregate.mockResolvedValue({ _count: { _all: 2 }, _max: { sortOrder: 4 } });
      mockPrisma.workStage.create.mockResolvedValue({ id: 's9' });
      mockPrisma.workStage.findFirst.mockResolvedValue({
        id: 's1',
        title: 'Электрика',
        status: 'PLANNED',
        plannedStartAt: null,
        plannedEndAt: null,
        startedAt: null,
      });
      mockPrisma.workStage.updateMany.mockResolvedValue({ count: 1 });
    });

    it('новый этап встаёт в конец и попадает в ленту', async () => {
      await service.addStage(CONTRACTOR_USER, 'w1', { title: 'Отделка', plannedEndAt: '2027-01-20' });

      expect(mockPrisma.workStage.create.mock.calls[0][0].data).toMatchObject({
        workId: 'w1',
        title: 'Отделка',
        sortOrder: 5,
      });
      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({ type: 'STAGE_ADDED', data: { stageId: 's9', title: 'Отделка' } }),
      );
    });

    it('первый этап получает порядок 0', async () => {
      mockPrisma.workStage.aggregate.mockResolvedValue({ _count: { _all: 0 }, _max: { sortOrder: null } });
      await service.addStage(CLIENT, 'w1', { title: 'Демонтаж' });
      expect(mockPrisma.workStage.create.mock.calls[0][0].data.sortOrder).toBe(0);
    });

    it('400, если этапов уже 50', async () => {
      mockPrisma.workStage.aggregate.mockResolvedValue({ _count: { _all: 50 }, _max: { sortOrder: 49 } });
      await expect(service.addStage(CLIENT, 'w1', { title: 'Ещё один' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('этап ищется вместе с ведением: чужой id даёт 404', async () => {
      mockPrisma.workStage.findFirst.mockResolvedValue(null);

      await expect(service.updateStage(CLIENT, 'w1', 's_other', { title: 'X' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(mockPrisma.workStage.findFirst.mock.calls[0][0].where).toEqual({
        id: 's_other',
        workId: 'w1',
      });
    });

    it('изменение дат этапа пишет событие с «было/стало»', async () => {
      await service.updateStage(CLIENT, 'w1', 's1', { plannedEndAt: '2026-12-20' });

      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          type: 'STAGE_UPDATED',
          data: {
            stageId: 's1',
            title: 'Электрика',
            changes: { plannedEndAt: { from: null, to: '2026-12-20' } },
          },
        }),
      );
    });

    it('взятие в работу ставит фактическое начало', async () => {
      await service.setStageStatus(CONTRACTOR_USER, 'w1', 's1', 'IN_PROGRESS');

      const call = mockPrisma.workStage.updateMany.mock.calls[0][0];
      // условие на прежний статус защищает от одновременного изменения
      expect(call.where).toEqual({ id: 's1', workId: 'w1', status: 'PLANNED' });
      expect(call.data.status).toBe('IN_PROGRESS');
      expect(call.data.startedAt).toBeInstanceOf(Date);
      expect(call.data.completedAt).toBeNull();
    });

    it('закрытие ставит фактическое окончание и сохраняет начало', async () => {
      const startedAt = new Date('2026-12-06T05:00:00Z');
      mockPrisma.workStage.findFirst.mockResolvedValue({
        id: 's1',
        title: 'Электрика',
        status: 'IN_PROGRESS',
        plannedStartAt: null,
        plannedEndAt: null,
        startedAt,
      });

      await service.setStageStatus(CONTRACTOR_USER, 'w1', 's1', 'DONE');

      const data = mockPrisma.workStage.updateMany.mock.calls[0][0].data;
      expect(data.startedAt).toBe(startedAt);
      expect(data.completedAt).toBeInstanceOf(Date);
      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          type: 'STAGE_STATUS_CHANGED',
          data: { stageId: 's1', title: 'Электрика', from: 'IN_PROGRESS', to: 'DONE' },
        }),
      );
      expect(mockEvents.notify).toHaveBeenCalledWith(
        expect.anything(),
        'WORK_STAGE_STATUS',
        expect.objectContaining({ title: 'Этап завершён', data: { stageId: 's1' } }),
      );
    });

    it('возврат в «запланирован» очищает фактические даты', async () => {
      mockPrisma.workStage.findFirst.mockResolvedValue({
        id: 's1',
        title: 'Электрика',
        status: 'DONE',
        plannedStartAt: null,
        plannedEndAt: null,
        startedAt: new Date(),
      });

      await service.setStageStatus(CLIENT, 'w1', 's1', 'PLANNED');
      expect(mockPrisma.workStage.updateMany.mock.calls[0][0].data).toEqual({
        status: 'PLANNED',
        startedAt: null,
        completedAt: null,
      });
    });

    it('тот же статус ничего не меняет', async () => {
      await service.setStageStatus(CLIENT, 'w1', 's1', 'PLANNED');
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockEvents.notify).not.toHaveBeenCalled();
    });

    it('409, если этап успела изменить вторая сторона', async () => {
      mockPrisma.workStage.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.setStageStatus(CLIENT, 'w1', 's1', 'IN_PROGRESS'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mockEvents.record).not.toHaveBeenCalled();
      expect(mockEvents.notify).not.toHaveBeenCalled();
    });

    describe('порядок', () => {
      beforeEach(() => {
        mockPrisma.workStage.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }, { id: 's3' }]);
        mockEvents.record.mockReturnValue('event-query');
        mockPrisma.workStage.update.mockImplementation((args: any) => args);
      });

      it('переставляет этапы и пишет событие одной транзакцией', async () => {
        await service.reorderStages(CLIENT, 'w1', { stageIds: ['s3', 's1', 's2'] });

        const batch = mockPrisma.$transaction.mock.calls[0][0];
        expect(batch).toEqual([
          { where: { id: 's3' }, data: { sortOrder: 0 } },
          { where: { id: 's1' }, data: { sortOrder: 1 } },
          { where: { id: 's2' }, data: { sortOrder: 2 } },
          'event-query',
        ]);
        expect(mockEvents.record).toHaveBeenCalledWith(
          mockPrisma,
          expect.objectContaining({ type: 'STAGES_REORDERED' }),
        );
      });

      it.each([
        ['не все этапы', ['s1', 's2']],
        ['чужой этап', ['s1', 's2', 's_other']],
        ['лишний этап', ['s1', 's2', 's3', 's4']],
      ])('400, если в списке %s', async (_name, stageIds) => {
        await expect(service.reorderStages(CLIENT, 'w1', { stageIds })).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      });

      it('тот же порядок ничего не меняет', async () => {
        await service.reorderStages(CLIENT, 'w1', { stageIds: ['s1', 's2', 's3'] });
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      });
    });

    it('удаление этапа оставляет запись в ленте с его названием', async () => {
      await service.removeStage(CLIENT, 'w1', 's1');

      expect(mockPrisma.workStage.delete).toHaveBeenCalledWith({ where: { id: 's1' } });
      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({ type: 'STAGE_REMOVED', data: { title: 'Электрика' } }),
      );
    });
  });

  /* ───────── задачи ───────── */

  describe('задачи', () => {
    const task = (overrides: Record<string, unknown> = {}) => ({
      id: 't1',
      title: 'Штробление',
      isDone: false,
      stage: { id: 's1', title: 'Электрика' },
      ...overrides,
    });

    beforeEach(() => {
      mockPrisma.workStage.findFirst.mockResolvedValue({ id: 's1', title: 'Электрика', status: 'PLANNED' });
      mockPrisma.workTask.aggregate.mockResolvedValue({ _count: { _all: 1 }, _max: { sortOrder: 0 } });
      mockPrisma.workTask.create.mockResolvedValue({ id: 't9' });
      mockPrisma.workTask.findFirst.mockResolvedValue(task());
    });

    it('добавляет задачу в конец чек-листа этапа', async () => {
      await service.addTask(CONTRACTOR_USER, 'w1', 's1', { title: 'Прокладка кабеля' });

      expect(mockPrisma.workTask.create.mock.calls[0][0].data).toEqual({
        stageId: 's1',
        title: 'Прокладка кабеля',
        sortOrder: 1,
      });
      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({ type: 'TASK_ADDED' }),
      );
    });

    it('400, если задач в этапе уже 50', async () => {
      mockPrisma.workTask.aggregate.mockResolvedValue({ _count: { _all: 50 }, _max: { sortOrder: 49 } });
      await expect(
        service.addTask(CLIENT, 'w1', 's1', { title: 'Ещё одна' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('задача ищется через этап своего ведения: чужой id даёт 404', async () => {
      mockPrisma.workTask.findFirst.mockResolvedValue(null);

      await expect(
        service.updateTask(CLIENT, 'w1', 't_other', { isDone: true }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(mockPrisma.workTask.findFirst.mock.calls[0][0].where).toEqual({
        id: 't_other',
        stage: { workId: 'w1' },
      });
    });

    it('отметка «выполнено» записывает, кто и когда', async () => {
      await service.updateTask(CONTRACTOR_USER, 'w1', 't1', { isDone: true });

      const data = mockPrisma.workTask.update.mock.calls[0][0].data;
      expect(data).toMatchObject({ isDone: true, doneById: CONTRACTOR_USER });
      expect(data.doneAt).toBeInstanceOf(Date);
      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({ type: 'TASK_DONE' }),
      );
    });

    it('снятие отметки очищает автора и время', async () => {
      mockPrisma.workTask.findFirst.mockResolvedValue(task({ isDone: true }));
      await service.updateTask(CLIENT, 'w1', 't1', { isDone: false });

      expect(mockPrisma.workTask.update.mock.calls[0][0].data).toMatchObject({
        isDone: false,
        doneAt: null,
        doneById: null,
      });
      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({ type: 'TASK_REOPENED' }),
      );
    });

    it('повторная отметка того же значения ничего не меняет', async () => {
      mockPrisma.workTask.findFirst.mockResolvedValue(task({ isDone: true }));
      await service.updateTask(CLIENT, 'w1', 't1', { isDone: true });

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockEvents.record).not.toHaveBeenCalled();
    });

    it('переименование и отметка в одном запросе дают два события', async () => {
      await service.updateTask(CLIENT, 'w1', 't1', { title: 'Штробление стен', isDone: true });

      const types = mockEvents.record.mock.calls.map((c) => c[1].type);
      expect(types).toEqual(['TASK_UPDATED', 'TASK_DONE']);
    });

    it('удаление задачи попадает в ленту', async () => {
      await service.removeTask(CLIENT, 'w1', 't1');

      expect(mockPrisma.workTask.delete).toHaveBeenCalledWith({ where: { id: 't1' } });
      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          type: 'TASK_REMOVED',
          data: { stageId: 's1', stageTitle: 'Электрика', title: 'Штробление' },
        }),
      );
    });
  });
});
