import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ReviewsService } from './reviews.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MinioService } from '../minio/minio.service';

const mockPrisma = {
  contractor: { findUnique: jest.fn() },
  project: { findUnique: jest.fn() },
  conversation: { findUnique: jest.fn() },
};

describe('ReviewsService.assertCanReview', () => {
  let service: ReviewsService;

  beforeEach(async () => {
    jest.resetAllMocks();
    mockPrisma.contractor.findUnique.mockResolvedValue({ id: 'c1' });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReviewsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: NotificationsService, useValue: {} },
        { provide: MinioService, useValue: {} },
      ],
    }).compile();

    service = module.get(ReviewsService);
  });

  const project = (responsibleContractorId: string | null) => ({
    id: 'p1',
    clientId: 'client',
    responsibleContractorId,
  });

  it('клиент проекта может оценить выбранного исполнителя', async () => {
    mockPrisma.project.findUnique.mockResolvedValue(project('c1'));
    await expect(service.assertCanReview('client', 'c1', 'p1')).resolves.toBeUndefined();
    // переписку в этом случае не проверяем
    expect(mockPrisma.conversation.findUnique).not.toHaveBeenCalled();
  });

  it('нельзя оценить другого исполнителя, если по проекту выбран свой', async () => {
    mockPrisma.project.findUnique.mockResolvedValue(project('c_other'));
    await expect(service.assertCanReview('client', 'c1', 'p1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('чужой проект использовать для отзыва нельзя', async () => {
    mockPrisma.project.findUnique.mockResolvedValue(project('c1'));
    await expect(service.assertCanReview('someone_else', 'c1', 'p1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('без выбранного исполнителя достаточно переписки по проекту', async () => {
    mockPrisma.project.findUnique.mockResolvedValue(project(null));
    mockPrisma.conversation.findUnique.mockResolvedValue({ id: 'conv_1' });

    await expect(service.assertCanReview('client', 'c1', 'p1')).resolves.toBeUndefined();
    expect(mockPrisma.conversation.findUnique).toHaveBeenCalledWith({
      where: {
        projectId_clientId_contractorId: { projectId: 'p1', clientId: 'client', contractorId: 'c1' },
      },
      select: { id: true },
    });
  });

  it('без выбранного исполнителя и без переписки отзыв запрещён', async () => {
    mockPrisma.project.findUnique.mockResolvedValue(project(null));
    mockPrisma.conversation.findUnique.mockResolvedValue(null);
    await expect(service.assertCanReview('client', 'c1', 'p1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('404, если исполнителя или проекта нет', async () => {
    mockPrisma.project.findUnique.mockResolvedValue(null);
    await expect(service.assertCanReview('client', 'c1', 'p1')).rejects.toBeInstanceOf(NotFoundException);

    mockPrisma.project.findUnique.mockResolvedValue(project('c1'));
    mockPrisma.contractor.findUnique.mockResolvedValue(null);
    await expect(service.assertCanReview('client', 'c1', 'p1')).rejects.toBeInstanceOf(NotFoundException);
  });
});
