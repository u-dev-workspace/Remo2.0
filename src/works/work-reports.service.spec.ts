import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { WorkReportsService, type ReportUploadPart } from './work-reports.service';
import type { WorkContext } from './work-access.service';

const CLIENT = 'user_client';
const CONTRACTOR_USER = 'user_contractor';
const TODAY = '2026-12-10';
const PRIVATE_BUCKET = 'remo-private';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

const mockPrisma = {
  workReport: {
    create: jest.fn(),
    delete: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
    findUniqueOrThrow: jest.fn(),
  },
  workStage: { findFirst: jest.fn() },
  $transaction: jest.fn(),
};
const mockAccess = { getContext: jest.fn(), getWritableContext: jest.fn() };
const mockEvents = { record: jest.fn(), notify: jest.fn(), count: jest.fn() };
const mockMinio = {
  getPrivateBucketName: jest.fn(),
  uploadBuffer: jest.fn(),
  deleteObject: jest.fn(),
  getPresignedUrl: jest.fn(),
  getPublicUrl: jest.fn(),
};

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

const field = (fieldname: string, value: unknown, valueTruncated = false): ReportUploadPart => ({
  type: 'field',
  fieldname,
  value,
  valueTruncated,
});

const file = (filename: string, buffer: Buffer, fieldname = 'files'): ReportUploadPart => ({
  type: 'file',
  fieldname,
  filename,
  mimetype: 'application/octet-stream',
  toBuffer: async () => buffer,
});

/** Имитация `req.parts()`: возвращает функцию и счётчик её вызовов. */
function parts(...items: ReportUploadPart[]) {
  const open = jest.fn(async function* () {
    for (const item of items) yield item;
  });
  return open;
}

function reportRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    createdAt: new Date('2026-12-10T06:00:00Z'),
    reportDate: new Date('2026-12-10T00:00:00.000Z'),
    text: 'Уложили плитку',
    authorId: CONTRACTOR_USER,
    author: { id: CONTRACTOR_USER, name: 'Алексей', avatarUrl: null },
    stage: { id: 's1', title: 'Отделка' },
    files: [
      { id: 'f1', key: 'works/w1/1-a.jpg', filename: 'плитка.jpg', mime: 'image/jpeg', size: 1024 },
    ],
    ...overrides,
  };
}

describe('WorkReportsService', () => {
  let service: WorkReportsService;

  beforeEach(() => {
    jest.resetAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockPrisma));
    mockAccess.getContext.mockResolvedValue(ctx());
    mockAccess.getWritableContext.mockResolvedValue(ctx());
    mockMinio.getPrivateBucketName.mockReturnValue(PRIVATE_BUCKET);
    mockMinio.uploadBuffer.mockResolvedValue(undefined);
    mockMinio.deleteObject.mockResolvedValue(undefined);
    mockMinio.getPresignedUrl.mockImplementation(
      async (key: string) => `http://minio.local/${PRIVATE_BUCKET}/${key}?X-Amz-Signature=abc`,
    );
    mockPrisma.workReport.create.mockResolvedValue({ id: 'r1' });
    mockPrisma.workReport.findUniqueOrThrow.mockResolvedValue(reportRow());
    service = new WorkReportsService(
      mockPrisma as any,
      mockAccess as any,
      mockEvents as any,
      mockMinio as any,
    );
  });

  afterEach(() => jest.useRealTimers());

  /* ───────── создание ───────── */

  describe('create', () => {
    it('доступ проверяется до чтения тела запроса', async () => {
      mockAccess.getWritableContext.mockRejectedValue(new ForbiddenException('ACCESS_DENIED'));
      const open = parts(file('a.jpg', JPEG));

      await expect(service.create('user_stranger', 'w1', open)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(open).not.toHaveBeenCalled();
      expect(mockMinio.uploadBuffer).not.toHaveBeenCalled();
    });

    it('409, если ведение только для чтения: тело запроса не читается', async () => {
      mockAccess.getWritableContext.mockRejectedValue(new ConflictException('только чтение'));
      const open = parts(file('a.jpg', JPEG));

      await expect(service.create(CLIENT, 'w1', open)).rejects.toBeInstanceOf(ConflictException);
      expect(open).not.toHaveBeenCalled();
    });

    it('кладёт файлы в приватный бакет под ключом works/<ведение>/…', async () => {
      mockPrisma.workStage.findFirst.mockResolvedValue({ id: 's1', title: 'Отделка' });

      await service.create(
        CONTRACTOR_USER,
        'w1',
        parts(
          field('stageId', 's1'),
          field('reportDate', '2026-12-09'),
          field('text', '  Уложили плитку  '),
          file('плитка.jpg', JPEG),
          file('шов.png', PNG),
        ),
      );

      expect(mockMinio.uploadBuffer).toHaveBeenCalledTimes(2);
      const [key1, buffer1, mime1, bucket1] = mockMinio.uploadBuffer.mock.calls[0];
      expect(key1).toMatch(/^works\/w1\/\d+-[0-9a-f-]{36}\.jpg$/);
      expect(buffer1).toBe(JPEG);
      expect(mime1).toBe('image/jpeg');
      expect(bucket1).toBe(PRIVATE_BUCKET);
      expect(mockMinio.uploadBuffer.mock.calls[1][0]).toMatch(/^works\/w1\/.+\.png$/);

      const data = mockPrisma.workReport.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        workId: 'w1',
        stageId: 's1',
        authorId: CONTRACTOR_USER,
        text: 'Уложили плитку',
      });
      expect(data.reportDate.toISOString()).toBe('2026-12-09T00:00:00.000Z');
      expect(data.files.create).toEqual([
        expect.objectContaining({
          workId: 'w1',
          uploadedById: CONTRACTOR_USER,
          filename: 'плитка.jpg',
          mime: 'image/jpeg',
          size: JPEG.length,
          sortOrder: 0,
        }),
        expect.objectContaining({ filename: 'шов.png', mime: 'image/png', sortOrder: 1 }),
      ]);
    });

    it('тип и расширение берутся из содержимого, а не из имени файла', async () => {
      await service.create(CONTRACTOR_USER, 'w1', parts(file('photo.exe', PNG)));

      const [key, , mime] = mockMinio.uploadBuffer.mock.calls[0];
      expect(key).toMatch(/\.png$/);
      expect(mime).toBe('image/png');
    });

    it('пишет событие в той же транзакции, уведомляет вторую сторону', async () => {
      mockPrisma.workStage.findFirst.mockResolvedValue({ id: 's1', title: 'Отделка' });

      await service.create(
        CONTRACTOR_USER,
        'w1',
        parts(field('stageId', 's1'), file('a.jpg', JPEG)),
      );

      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          type: 'REPORT_ADDED',
          actorId: CONTRACTOR_USER,
          data: {
            reportId: 'r1',
            reportDate: TODAY,
            filesCount: 1,
            stageId: 's1',
            stageTitle: 'Отделка',
          },
        }),
      );
      expect(mockEvents.notify).toHaveBeenCalledWith(
        expect.anything(),
        'WORK_REPORT_ADDED',
        expect.objectContaining({ data: { reportId: 'r1', stageId: 's1' } }),
      );
      expect(mockEvents.count).toHaveBeenCalledWith('report_added', 'contractor');
    });

    it('без даты отчёт относится к сегодняшнему дню', async () => {
      await service.create(CONTRACTOR_USER, 'w1', parts(file('a.jpg', JPEG)));
      expect(
        mockPrisma.workReport.create.mock.calls[0][0].data.reportDate.toISOString(),
      ).toBe(`${TODAY}T00:00:00.000Z`);
    });

    it('пустые поля формы считаются незаданными', async () => {
      await service.create(
        CONTRACTOR_USER,
        'w1',
        parts(field('stageId', ''), field('reportDate', ' '), field('text', ''), file('a.jpg', JPEG)),
      );

      const data = mockPrisma.workReport.create.mock.calls[0][0].data;
      expect(data.stageId).toBeNull();
      expect(data.text).toBeNull();
      expect(mockPrisma.workStage.findFirst).not.toHaveBeenCalled();
    });

    describe('отказ: загруженные файлы удаляются, отчёт не создаётся', () => {
      const expectDiscarded = (count: number) => {
        expect(mockMinio.deleteObject).toHaveBeenCalledTimes(count);
        for (const [key, bucket] of mockMinio.deleteObject.mock.calls) {
          expect(key).toMatch(/^works\/w1\//);
          expect(bucket).toBe(PRIVATE_BUCKET);
        }
        expect(mockEvents.notify).not.toHaveBeenCalled();
      };

      it('400 на файл, который не является фото', async () => {
        const open = parts(file('a.jpg', JPEG), file('virus.jpg', Buffer.from('<html>')));

        await expect(service.create(CONTRACTOR_USER, 'w1', open)).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(mockMinio.uploadBuffer).toHaveBeenCalledTimes(1);
        expectDiscarded(1);
        expect(mockPrisma.workReport.create).not.toHaveBeenCalled();
      });

      it('413 на файл больше лимита', async () => {
        const tooLarge: ReportUploadPart = {
          type: 'file',
          fieldname: 'files',
          filename: 'big.jpg',
          toBuffer: async () => {
            throw Object.assign(new Error('request file too large'), {
              code: 'FST_REQ_FILE_TOO_LARGE',
            });
          },
        };

        await expect(
          service.create(CONTRACTOR_USER, 'w1', parts(file('a.jpg', JPEG), tooLarge)),
        ).rejects.toBeInstanceOf(PayloadTooLargeException);
        expectDiscarded(1);
        expect(mockPrisma.workReport.create).not.toHaveBeenCalled();
      });

      it('413, если разбор тела сообщает о превышении числа файлов', async () => {
        const open = jest.fn(async function* (): AsyncGenerator<ReportUploadPart> {
          yield file('a.jpg', JPEG);
          throw Object.assign(new Error('reach files limit'), { code: 'FST_FILES_LIMIT' });
        });

        await expect(service.create(CONTRACTOR_USER, 'w1', open)).rejects.toBeInstanceOf(
          PayloadTooLargeException,
        );
        expectDiscarded(1);
      });

      it('413, если файлов больше десяти', async () => {
        const eleven = Array.from({ length: 11 }, (_, i) => file(`p${i}.jpg`, JPEG));

        await expect(
          service.create(CONTRACTOR_USER, 'w1', parts(...eleven)),
        ).rejects.toBeInstanceOf(PayloadTooLargeException);
        expect(mockMinio.uploadBuffer).toHaveBeenCalledTimes(10);
        expectDiscarded(10);
      });

      it('400, если файл пришёл не в поле files', async () => {
        await expect(
          service.create(CONTRACTOR_USER, 'w1', parts(file('a.jpg', JPEG, 'avatar'))),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(mockMinio.uploadBuffer).not.toHaveBeenCalled();
      });

      it('400 без единого фото', async () => {
        await expect(
          service.create(CONTRACTOR_USER, 'w1', parts(field('text', 'Только текст'))),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(mockPrisma.workReport.create).not.toHaveBeenCalled();
      });

      it.each([
        ['дата не в формате ГГГГ-ММ-ДД', field('reportDate', '10.12.2026')],
        ['несуществующая дата', field('reportDate', '2026-02-30')],
        ['дата в будущем', field('reportDate', '2026-12-11')],
        ['слишком длинный текст', field('text', 'я'.repeat(4001))],
        ['поле обрезано при разборе', field('text', 'обрывок', true)],
        ['поле не строка', field('stageId', { id: 's1' })],
      ])('400: %s', async (_name, badField) => {
        await expect(
          service.create(CONTRACTOR_USER, 'w1', parts(badField, file('a.jpg', JPEG))),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(mockPrisma.workReport.create).not.toHaveBeenCalled();
      });

      it('поля после файлов тоже проверяются, загруженное удаляется', async () => {
        await expect(
          service.create(
            CONTRACTOR_USER,
            'w1',
            parts(file('a.jpg', JPEG), field('reportDate', 'вчера')),
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
        expectDiscarded(1);
      });

      it('404, если этап из другого ведения', async () => {
        mockPrisma.workStage.findFirst.mockResolvedValue(null);

        await expect(
          service.create(
            CONTRACTOR_USER,
            'w1',
            parts(field('stageId', 's_other'), file('a.jpg', JPEG)),
          ),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(mockPrisma.workStage.findFirst.mock.calls[0][0].where).toEqual({
          id: 's_other',
          workId: 'w1',
        });
        expectDiscarded(1);
      });

      it('сбой записи в базу', async () => {
        mockPrisma.workReport.create.mockRejectedValue(new Error('db down'));

        await expect(
          service.create(CONTRACTOR_USER, 'w1', parts(file('a.jpg', JPEG), file('b.png', PNG))),
        ).rejects.toThrow('db down');
        expectDiscarded(2);
      });

      it('сбой загрузки в хранилище на втором файле', async () => {
        mockMinio.uploadBuffer.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('minio down'));

        await expect(
          service.create(CONTRACTOR_USER, 'w1', parts(file('a.jpg', JPEG), file('b.png', PNG))),
        ).rejects.toThrow('minio down');
        expectDiscarded(1);
      });
    });

    it('неизвестные поля формы игнорируются', async () => {
      await service.create(
        CONTRACTOR_USER,
        'w1',
        parts(field('authorId', CLIENT), field('workId', 'w2'), file('a.jpg', JPEG)),
      );

      const data = mockPrisma.workReport.create.mock.calls[0][0].data;
      expect(data.authorId).toBe(CONTRACTOR_USER);
      expect(data.workId).toBe('w1');
    });
  });

  /* ───────── чтение ───────── */

  describe('list', () => {
    it('отдаёт отчёты только участнику', async () => {
      mockAccess.getContext.mockRejectedValue(new ForbiddenException('ACCESS_DENIED'));

      await expect(service.list('user_stranger', 'w1', {})).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.workReport.findMany).not.toHaveBeenCalled();
      expect(mockMinio.getPresignedUrl).not.toHaveBeenCalled();
    });

    it('файлы отдаются временными ссылками из приватного бакета, ключ наружу не уходит', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-10T06:47:13Z'));
      mockPrisma.workReport.findMany.mockResolvedValue([reportRow()]);

      const result = await service.list(CLIENT, 'w1', {});

      expect(mockMinio.getPresignedUrl).toHaveBeenCalledWith('works/w1/1-a.jpg', 7200, {
        bucket: PRIVATE_BUCKET,
        // момент подписи округлён до получаса: ссылка стабильна между запросами
        requestDate: new Date('2026-12-10T06:30:00.000Z'),
        respHeaders: { 'response-cache-control': 'private, max-age=3600' },
      });
      expect(mockMinio.getPublicUrl).not.toHaveBeenCalled();

      const [report] = result.items;
      expect(report.files).toEqual([
        {
          id: 'f1',
          filename: 'плитка.jpg',
          mime: 'image/jpeg',
          size: 1024,
          url: `http://minio.local/${PRIVATE_BUCKET}/works/w1/1-a.jpg?X-Amz-Signature=abc`,
          urlExpiresAt: new Date('2026-12-10T08:30:00.000Z'),
        },
      ]);
      expect(report.files[0]).not.toHaveProperty('key');
      expect(report).toMatchObject({
        id: 'r1',
        reportDate: '2026-12-10',
        stage: { id: 's1', title: 'Отделка' },
        author: { id: CONTRACTOR_USER },
      });
    });

    it('удалить можно только свой отчёт и только пока ведение идёт', async () => {
      mockPrisma.workReport.findMany.mockResolvedValue([
        reportRow({ id: 'mine', authorId: CLIENT }),
        reportRow({ id: 'theirs', authorId: CONTRACTOR_USER }),
      ]);

      mockAccess.getContext.mockResolvedValue(ctx({ userId: CLIENT, role: 'client' }));
      const active = await service.list(CLIENT, 'w1', {});
      expect(active.items.map((r) => [r.id, r.canDelete])).toEqual([
        ['mine', true],
        ['theirs', false],
      ]);

      mockAccess.getContext.mockResolvedValue(
        ctx({ userId: CLIENT, role: 'client', state: 'COMPLETED', canWrite: false }),
      );
      const closed = await service.list(CLIENT, 'w1', {});
      expect(closed.items.every((r) => r.canDelete === false)).toBe(true);
    });

    it('фильтр по этапу и страницы', async () => {
      mockPrisma.workReport.findMany.mockResolvedValue([
        reportRow({ id: 'r3' }),
        reportRow({ id: 'r2' }),
        reportRow({ id: 'r1' }),
      ]);

      const result = await service.list(CLIENT, 'w1', { stageId: 's1', limit: 2, cursor: 'r4' });

      expect(mockPrisma.workReport.findMany.mock.calls[0][0]).toMatchObject({
        where: { workId: 'w1', stageId: 's1' },
        take: 3,
        cursor: { id: 'r4' },
        skip: 1,
      });
      expect(result.items.map((r) => r.id)).toEqual(['r3', 'r2']);
      expect(result.nextCursor).toBe('r2');
    });
  });

  /* ───────── удаление ───────── */

  describe('remove', () => {
    const stored = (authorId: string) => ({
      id: 'r1',
      authorId,
      reportDate: new Date('2026-12-10T00:00:00.000Z'),
      stage: { id: 's1', title: 'Отделка' },
      files: [{ key: 'works/w1/1-a.jpg' }, { key: 'works/w1/2-b.png' }],
    });

    it('404, если отчёт не из этого ведения', async () => {
      mockPrisma.workReport.findFirst.mockResolvedValue(null);

      await expect(service.remove(CONTRACTOR_USER, 'w1', 'r_other')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(mockPrisma.workReport.findFirst.mock.calls[0][0].where).toEqual({
        id: 'r_other',
        workId: 'w1',
      });
    });

    it('403, если отчёт добавил другой участник', async () => {
      mockPrisma.workReport.findFirst.mockResolvedValue(stored(CLIENT));

      await expect(service.remove(CONTRACTOR_USER, 'w1', 'r1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(mockPrisma.workReport.delete).not.toHaveBeenCalled();
      expect(mockMinio.deleteObject).not.toHaveBeenCalled();
    });

    it('409, если ведение только для чтения', async () => {
      mockAccess.getWritableContext.mockRejectedValue(new ConflictException('только чтение'));

      await expect(service.remove(CONTRACTOR_USER, 'w1', 'r1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(mockPrisma.workReport.findFirst).not.toHaveBeenCalled();
    });

    it('автор удаляет отчёт: запись, событие, затем файлы из приватного бакета', async () => {
      mockPrisma.workReport.findFirst.mockResolvedValue(stored(CONTRACTOR_USER));

      const result = await service.remove(CONTRACTOR_USER, 'w1', 'r1');

      expect(mockPrisma.workReport.delete).toHaveBeenCalledWith({ where: { id: 'r1' } });
      expect(mockEvents.record).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          type: 'REPORT_REMOVED',
          data: { reportDate: '2026-12-10', filesCount: 2, stageTitle: 'Отделка' },
        }),
      );
      expect(mockMinio.deleteObject.mock.calls).toEqual([
        ['works/w1/1-a.jpg', PRIVATE_BUCKET],
        ['works/w1/2-b.png', PRIVATE_BUCKET],
      ]);
      expect(result).toEqual({ ok: true });
    });

    it('сбой удаления файла из хранилища не отменяет удаление отчёта', async () => {
      mockPrisma.workReport.findFirst.mockResolvedValue(stored(CONTRACTOR_USER));
      mockMinio.deleteObject.mockRejectedValue(new Error('minio down'));

      await expect(service.remove(CONTRACTOR_USER, 'w1', 'r1')).resolves.toEqual({ ok: true });
      expect(mockMinio.deleteObject).toHaveBeenCalledTimes(2);
    });
  });
});
