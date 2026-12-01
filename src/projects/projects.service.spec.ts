import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { ProjectsService } from './projects.service';
import { PrismaService } from '../prisma/prisma.service';
import { MinioService } from '../minio/minio.service';
import { MetricsService } from '../common/metrics/metrics.service';

const mockPrisma = {
  project: { findMany: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
  attachment: { findMany: jest.fn(), create: jest.fn(), delete: jest.fn() },
  projectStatusHistory: { create: jest.fn() },
  projectAssignment: { updateMany: jest.fn() },
  $transaction: jest.fn(),
};

const mockMinio = { putObject: jest.fn(), getObject: jest.fn(), removeObject: jest.fn() };

const mockMetrics = {
  projectsCreatedTotal: { inc: jest.fn() },
};

describe('ProjectsService', () => {
  let service: ProjectsService;

  beforeEach(async () => {
    jest.resetAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockPrisma));
    mockPrisma.project.update.mockImplementation(async ({ data }: any) => ({ id: 'p1', ...data }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MinioService, useValue: mockMinio },
        { provide: MetricsService, useValue: mockMetrics },
      ],
    }).compile();

    service = module.get<ProjectsService>(ProjectsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('remove', () => {
    it('удаляет проект без переписки', async () => {
      mockPrisma.project.findUnique.mockResolvedValue({ id: 'p1', status: 'OPEN' });
      mockPrisma.project.delete.mockResolvedValue({});
      await expect(service.remove('p1')).resolves.toEqual({ ok: true });
    });

    it('404, если проекта нет', async () => {
      mockPrisma.project.findUnique.mockResolvedValue(null);
      await expect(service.remove('p1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('проект в работе удалить нельзя', async () => {
      mockPrisma.project.findUnique.mockResolvedValue({ id: 'p1', status: 'IN_PROGRESS' });
      await expect(service.remove('p1')).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrisma.project.delete).not.toHaveBeenCalled();
    });

    it('проект с перепиской: понятный 409 вместо 500', async () => {
      mockPrisma.project.findUnique.mockResolvedValue({ id: 'p1', status: 'OPEN' });
      mockPrisma.project.delete.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: 'test' }),
      );
      await expect(service.remove('p1')).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('changeStatus', () => {
    const projectIn = (status: string, responsibleContractorId: string | null = null) =>
      mockPrisma.project.findUnique.mockResolvedValue({ id: 'p1', status, responsibleContractorId });

    it('404, если проекта нет', async () => {
      mockPrisma.project.findUnique.mockResolvedValue(null);
      await expect(service.changeStatus('p1', 'OPEN' as any, 'u1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it.each([
      ['OPEN', 'IN_PROGRESS'],
      ['IN_TALK', 'IN_PROGRESS'],
      ['DRAFT', 'IN_PROGRESS'],
    ])('вручную из %s в %s перевести нельзя: только через принятие назначения', async (from, to) => {
      projectIn(from);
      await expect(service.changeStatus('p1', to as any, 'u1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.project.update).not.toHaveBeenCalled();
    });

    it.each(['OPEN', 'IN_TALK', 'ARCHIVED', 'DRAFT'])(
      'из IN_PROGRESS вручную нельзя в %s: только завершить',
      async (to) => {
        projectIn('IN_PROGRESS', 'c1');
        await expect(service.changeStatus('p1', to as any, 'u1')).rejects.toBeInstanceOf(BadRequestException);
      },
    );

    it('завершение проекта в работе завершает назначение и сохраняет исполнителя', async () => {
      projectIn('IN_PROGRESS', 'c1');

      await service.changeStatus('p1', 'CLOSED' as any, 'u1');

      expect(mockPrisma.project.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { status: 'CLOSED' }, // responsibleContractorId не трогаем
      });
      expect(mockPrisma.projectAssignment.updateMany).toHaveBeenCalledWith({
        where: { projectId: 'p1', status: 'ACCEPTED' },
        data: { status: 'COMPLETED', activeFor: null },
      });
      expect(mockPrisma.projectStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          from: 'IN_PROGRESS',
          to: 'CLOSED',
          changedById: 'u1',
          contractorId: 'c1',
        }),
      });
    });

    it.each(['CLOSED', 'ARCHIVED'])(
      'закрытие открытого проекта (%s) отменяет предложение, ждущее ответа',
      async (to) => {
        projectIn('OPEN');

        await service.changeStatus('p1', to as any, 'u1');

        expect(mockPrisma.projectAssignment.updateMany).toHaveBeenCalledWith({
          where: { projectId: 'p1', status: 'PENDING' },
          data: expect.objectContaining({ status: 'CANCELLED', activeFor: null }),
        });
      },
    );

    it('повторное открытие из архива снимает прежнего исполнителя', async () => {
      projectIn('ARCHIVED', 'c1');

      await service.changeStatus('p1', 'OPEN' as any, 'u1');

      expect(mockPrisma.project.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { status: 'OPEN', responsibleContractorId: null },
      });
      // в истории прежний исполнитель остаётся
      expect(mockPrisma.projectStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ contractorId: 'c1' }),
      });
    });

    it('тот же статус ничего не меняет', async () => {
      projectIn('OPEN');
      await service.changeStatus('p1', 'OPEN' as any, 'u1');
      expect(mockPrisma.project.update).not.toHaveBeenCalled();
      expect(mockPrisma.projectStatusHistory.create).not.toHaveBeenCalled();
    });
  });
});
