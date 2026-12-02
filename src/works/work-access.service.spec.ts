import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { WorkAccessService, workRoleOf } from './work-access.service';

const CLIENT = 'user_client';
const CONTRACTOR_USER = 'user_contractor';
const STRANGER = 'user_stranger';

const mockPrisma = { work: { findUnique: jest.fn() } };

/** Ведение в том виде, в каком его читает сервис (WORK_ACCESS_SELECT). */
function work(overrides: { status?: string; companyName?: string | null; clientName?: string | null } = {}) {
  return {
    id: 'w1',
    projectId: 'p1',
    project: {
      title: 'Ремонт кухни',
      clientId: CLIENT,
      client: { name: 'clientName' in overrides ? overrides.clientName : 'Айгуль' },
    },
    assignment: {
      status: overrides.status ?? 'ACCEPTED',
      contractor: {
        userId: CONTRACTOR_USER,
        companyName: 'companyName' in overrides ? overrides.companyName : 'СтройМастер',
        user: { name: 'Алексей' },
      },
    },
  };
}

function build(timeZone?: string) {
  return new WorkAccessService(mockPrisma as any, { get: () => timeZone } as any);
}

describe('WorkAccessService', () => {
  let service: WorkAccessService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = build();
  });

  afterEach(() => jest.useRealTimers());

  describe('getContext', () => {
    it('404, если ведения нет', async () => {
      mockPrisma.work.findUnique.mockResolvedValue(null);
      await expect(service.getContext('nope', CLIENT)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('403 постороннему пользователю', async () => {
      mockPrisma.work.findUnique.mockResolvedValue(work());
      await expect(service.getContext('w1', STRANGER)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('клиент заказа получает роль client, вторая сторона — исполнитель', async () => {
      mockPrisma.work.findUnique.mockResolvedValue(work());
      const ctx = await service.getContext('w1', CLIENT);

      expect(ctx).toMatchObject({
        workId: 'w1',
        projectId: 'p1',
        projectTitle: 'Ремонт кухни',
        userId: CLIENT,
        role: 'client',
        actorName: 'Айгуль',
        otherUserId: CONTRACTOR_USER,
        state: 'ACTIVE',
        canWrite: true,
      });
    });

    it('исполнитель назначения получает роль contractor, вторая сторона — клиент', async () => {
      mockPrisma.work.findUnique.mockResolvedValue(work());
      const ctx = await service.getContext('w1', CONTRACTOR_USER);

      expect(ctx).toMatchObject({
        role: 'contractor',
        actorName: 'СтройМастер',
        otherUserId: CLIENT,
        clientUserId: CLIENT,
        contractorUserId: CONTRACTOR_USER,
      });
    });

    it('доступ определяется назначением ведения, а не текущим исполнителем заказа', async () => {
      // После расторжения клиент выбрал другого исполнителя: в заказе теперь
      // записан он, но к старому ведению он отношения не имеет.
      mockPrisma.work.findUnique.mockResolvedValue({
        ...work({ status: 'RELEASED' }),
        project: {
          title: 'Ремонт кухни',
          clientId: CLIENT,
          client: { name: 'Айгуль' },
          responsibleContractor: { userId: STRANGER },
        },
      });

      await expect(service.getContext('w1', STRANGER)).rejects.toBeInstanceOf(ForbiddenException);
      const former = await service.getContext('w1', CONTRACTOR_USER);
      expect(former.role).toBe('contractor');
      // и сервис вообще не запрашивает из базы текущего исполнителя заказа
      const select = mockPrisma.work.findUnique.mock.calls[0][0].select;
      expect(JSON.stringify(select)).not.toContain('responsibleContractor');
    });

    it('имя подставляется запасное, если не заполнено', async () => {
      mockPrisma.work.findUnique.mockResolvedValue(work({ clientName: null, companyName: '  ' }));
      expect((await service.getContext('w1', CLIENT)).actorName).toBe('Клиент');
      expect((await service.getContext('w1', CONTRACTOR_USER)).actorName).toBe('Алексей');
    });

    it.each([
      ['ACCEPTED', 'ACTIVE', true],
      ['COMPLETED', 'COMPLETED', false],
      ['RELEASED', 'TERMINATED', false],
      ['PENDING', 'TERMINATED', false],
      ['DECLINED', 'TERMINATED', false],
      ['CANCELLED', 'TERMINATED', false],
    ])('назначение %s → состояние %s, можно менять: %s', async (status, state, canWrite) => {
      mockPrisma.work.findUnique.mockResolvedValue(work({ status }));
      const ctx = await service.getContext('w1', CLIENT);
      expect(ctx.state).toBe(state);
      expect(ctx.canWrite).toBe(canWrite);
    });

    it('«сегодня» считается в часовом поясе приложения', async () => {
      // 20:00 UTC 1 декабря — в Алматы уже 2 декабря
      jest.useFakeTimers().setSystemTime(new Date('2026-12-01T20:00:00Z'));
      mockPrisma.work.findUnique.mockResolvedValue(work());

      expect((await build().getContext('w1', CLIENT)).today).toBe('2026-12-02');
      expect((await build('UTC').getContext('w1', CLIENT)).today).toBe('2026-12-01');
    });
  });

  describe('getWritableContext', () => {
    it('пропускает участника, пока назначение принято', async () => {
      mockPrisma.work.findUnique.mockResolvedValue(work());
      await expect(service.getWritableContext('w1', CONTRACTOR_USER)).resolves.toMatchObject({
        canWrite: true,
      });
    });

    it.each(['COMPLETED', 'RELEASED', 'CANCELLED'])(
      '409, если назначение в статусе %s: ведение только для чтения',
      async (status) => {
        mockPrisma.work.findUnique.mockResolvedValue(work({ status }));
        await expect(service.getWritableContext('w1', CLIENT)).rejects.toBeInstanceOf(
          ConflictException,
        );
      },
    );

    it('постороннему по-прежнему 403, а не 409', async () => {
      mockPrisma.work.findUnique.mockResolvedValue(work({ status: 'RELEASED' }));
      await expect(service.getWritableContext('w1', STRANGER)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('workRoleOf', () => {
    it('различает клиента, исполнителя и постороннего', () => {
      expect(workRoleOf(CLIENT, CONTRACTOR_USER, CLIENT)).toBe('client');
      expect(workRoleOf(CLIENT, CONTRACTOR_USER, CONTRACTOR_USER)).toBe('contractor');
      expect(workRoleOf(CLIENT, CONTRACTOR_USER, STRANGER)).toBeNull();
    });
  });
});
