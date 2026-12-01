import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { NotificationsService } from './notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { AlertDecision } from './dto/respond-alert.dto';
import { ALERT_RESPONDING_EVENT } from './notification.events';

const mockPrisma = {
  notification: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
};
const mockEvents = { emitAsync: jest.fn() };

const pendingAlert = {
  id: 'n1',
  userId: 'u1',
  type: 'ALERT',
  status: 'PENDING',
  data: { kind: 'ASSIGNMENT_OFFER', assignmentId: 'as_1' },
};

describe('NotificationsService.respondToAlert', () => {
  let service: NotificationsService;

  beforeEach(async () => {
    jest.resetAllMocks();
    mockEvents.emitAsync.mockResolvedValue([]);
    mockPrisma.notification.update.mockImplementation(async ({ data }: any) => ({ ...pendingAlert, ...data }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: EventEmitter2, useValue: mockEvents },
      ],
    }).compile();
    service = module.get(NotificationsService);
  });

  it('сначала отдаёт алерт владельцу через событие, потом меняет статус', async () => {
    mockPrisma.notification.findUnique.mockResolvedValue(pendingAlert);
    const order: string[] = [];
    mockEvents.emitAsync.mockImplementation(async () => { order.push('event'); return []; });
    mockPrisma.notification.update.mockImplementation(async () => { order.push('update'); return {}; });

    await service.respondToAlert('u1', 'n1', AlertDecision.ACCEPT);

    expect(order).toEqual(['event', 'update']);
    expect(mockEvents.emitAsync).toHaveBeenCalledWith(ALERT_RESPONDING_EVENT, {
      notification: pendingAlert,
      userId: 'u1',
      decision: AlertDecision.ACCEPT,
    });
    expect(mockPrisma.notification.update).toHaveBeenCalledWith({
      where: { id: 'n1' },
      data: expect.objectContaining({ status: 'ACCEPTED' }),
    });
  });

  it('если владелец алерта отказал, статус уведомления не меняется', async () => {
    mockPrisma.notification.findUnique.mockResolvedValue(pendingAlert);
    mockEvents.emitAsync.mockRejectedValue(new ConflictException('Предложение уже обработано'));

    await expect(service.respondToAlert('u1', 'n1', AlertDecision.ACCEPT)).rejects.toBeInstanceOf(ConflictException);
    expect(mockPrisma.notification.update).not.toHaveBeenCalled();
  });

  it('чужой алерт не виден', async () => {
    mockPrisma.notification.findUnique.mockResolvedValue({ ...pendingAlert, userId: 'someone_else' });
    await expect(service.respondToAlert('u1', 'n1', AlertDecision.ACCEPT)).rejects.toBeInstanceOf(NotFoundException);
    expect(mockEvents.emitAsync).not.toHaveBeenCalled();
  });

  it('уже обработанный алерт повторно не обрабатывается', async () => {
    mockPrisma.notification.findUnique.mockResolvedValue({ ...pendingAlert, status: 'ACCEPTED' });
    await expect(service.respondToAlert('u1', 'n1', AlertDecision.REJECT)).rejects.toBeInstanceOf(BadRequestException);
    expect(mockEvents.emitAsync).not.toHaveBeenCalled();
  });

  it('closeAlert трогает только необработанный алерт', async () => {
    await service.closeAlert('n1', 'REJECTED');
    expect(mockPrisma.notification.updateMany).toHaveBeenCalledWith({
      where: { id: 'n1', type: 'ALERT', status: 'PENDING' },
      data: expect.objectContaining({ status: 'REJECTED' }),
    });
  });
});
