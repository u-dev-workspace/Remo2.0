import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { MinioService } from '../minio/minio.service';
import { PUBLIC_USER_SELECT } from '../common/selects';
import { WorkAccessService, type WorkContext } from './work-access.service';
import { WorkEventsService } from './work-events.service';
import {
  WORK_EVENT,
  WORK_LIMITS,
  WORK_NOTIFICATION,
  WORKS_KEY_PREFIX,
} from './works.constants';
import {
  cleanFilename,
  dateOnlyToDb,
  dbToDateOnly,
  roundDownTo,
  sniffImage,
} from './works.util';
import { WorkReportFieldsDto, type ListReportsQueryDto } from './dto/work.dto';

/**
 * Часть multipart-запроса в том виде, в каком её отдаёт `@fastify/multipart`
 * (`req.parts()`). Описана здесь, чтобы сервис не зависел от HTTP-слоя и
 * его можно было проверять тестами.
 */
export type ReportUploadPart =
  | { type: 'field'; fieldname: string; value: unknown; valueTruncated?: boolean }
  | {
      type: 'file';
      fieldname: string;
      filename?: string;
      mimetype?: string;
      /** Читает файл целиком; бросает ошибку, если он больше лимита. */
      toBuffer: () => Promise<Buffer>;
    };

type UploadedFile = { key: string; filename: string; mime: string; size: number };

const REPORT_FIELDS = new Set(['stageId', 'reportDate', 'text']);

const REPORT_SELECT = {
  id: true,
  createdAt: true,
  reportDate: true,
  text: true,
  authorId: true,
  author: { select: PUBLIC_USER_SELECT },
  stage: { select: { id: true, title: true } },
  files: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: { id: true, key: true, filename: true, mime: true, size: true },
  },
} satisfies Prisma.WorkReportSelect;

type ReportRow = Prisma.WorkReportGetPayload<{ select: typeof REPORT_SELECT }>;

const FILE_MB = Math.round(WORK_LIMITS.FILE_BYTES_MAX / (1024 * 1024));

/**
 * Ошибки `@fastify/multipart` — не HttpException, общий фильтр ответил бы
 * на них 500. Переводим в понятные 413 и 400.
 */
function mapUploadError(e: unknown): unknown {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || !code.startsWith('FST_')) return e;
  switch (code) {
    case 'FST_REQ_FILE_TOO_LARGE':
      return new PayloadTooLargeException(`Файл больше ${FILE_MB} МБ`);
    case 'FST_FILES_LIMIT':
      return new PayloadTooLargeException(
        `В одном отчёте не больше ${WORK_LIMITS.REPORT_FILES_MAX} фото`,
      );
    case 'FST_PARTS_LIMIT':
    case 'FST_FIELDS_LIMIT':
      return new PayloadTooLargeException('Слишком много полей в запросе');
    default:
      return new BadRequestException('Некорректный multipart-запрос');
  }
}

/**
 * Фотоотчёты ведения. Файлы лежат в приватном бакете MinIO под ключом
 * `works/<workId>/…` и отдаются только участникам по временным ссылкам.
 */
@Injectable()
export class WorkReportsService {
  private readonly logger = new Logger(WorkReportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkAccessService,
    private readonly events: WorkEventsService,
    private readonly minio: MinioService,
  ) {}

  /** Отчёты ведения: новые сверху, постранично. У каждого файла временная ссылка. */
  async list(userId: string, workId: string, query: ListReportsQueryDto) {
    const ctx = await this.access.getContext(workId, userId);
    const limit = query.limit ?? WORK_LIMITS.REPORTS_PAGE_DEFAULT;

    const rows = await this.prisma.workReport.findMany({
      where: { workId, ...(query.stageId ? { stageId: query.stageId } : {}) },
      orderBy: [{ reportDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      select: REPORT_SELECT,
    });

    const page = rows.slice(0, limit);
    const signedAt = this.signingMoment();
    return {
      items: await Promise.all(page.map((row) => this.present(row, ctx, signedAt))),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  /**
   * Создаёт фотоотчёт из multipart-запроса: текстовые поля `stageId`,
   * `reportDate`, `text` и файлы в поле `files`.
   *
   * `openParts` вызывается только после проверки доступа: тело запроса
   * постороннего пользователя не читается вовсе.
   */
  async create(userId: string, workId: string, openParts: () => AsyncIterable<ReportUploadPart>) {
    const ctx = await this.access.getWritableContext(workId, userId);
    const bucket = this.minio.getPrivateBucketName();

    const uploaded: UploadedFile[] = [];
    let reportId: string;
    let stage: { id: string; title: string } | null = null;
    let reportDate: string;

    try {
      const fields: Record<string, string> = {};

      for await (const part of openParts()) {
        if (part.type === 'field') {
          this.readField(part, fields);
          continue;
        }
        // Файл читается целиком до следующей части. toBuffer() бросает ошибку
        // на файле больше лимита; ручное чтение потока молча обрезало бы его.
        const buffer = await part.toBuffer();
        if (part.fieldname !== 'files') {
          throw new BadRequestException('Файлы передаются в поле files');
        }
        if (uploaded.length >= WORK_LIMITS.REPORT_FILES_MAX) {
          throw new PayloadTooLargeException(
            `В одном отчёте не больше ${WORK_LIMITS.REPORT_FILES_MAX} фото`,
          );
        }
        const image = sniffImage(buffer);
        if (!image) {
          throw new BadRequestException(
            `Файл «${cleanFilename(part.filename, 'без имени')}» не подходит: нужны фото JPEG, PNG или WebP`,
          );
        }
        // Расширение и тип берём из содержимого, а не из имени и заголовка клиента.
        const key = `${WORKS_KEY_PREFIX}/${workId}/${Date.now()}-${randomUUID()}.${image.ext}`;
        await this.minio.uploadBuffer(key, buffer, image.mime, bucket);
        uploaded.push({
          key,
          filename: cleanFilename(part.filename, `photo.${image.ext}`),
          mime: image.mime,
          size: buffer.length,
        });
      }

      const dto = await this.validateFields(fields);
      if (uploaded.length === 0) {
        throw new BadRequestException('Добавьте хотя бы одно фото');
      }

      reportDate = dto.reportDate ?? ctx.today;
      if (reportDate > ctx.today) {
        throw new BadRequestException('Дата отчёта не может быть в будущем');
      }

      if (dto.stageId) {
        stage = await this.prisma.workStage.findFirst({
          where: { id: dto.stageId, workId },
          select: { id: true, title: true },
        });
        if (!stage) throw new NotFoundException('Stage not found');
      }

      const stageRef = stage;
      const date = reportDate;
      reportId = await this.prisma.$transaction(async (tx) => {
        const report = await tx.workReport.create({
          data: {
            workId,
            stageId: stageRef?.id ?? null,
            authorId: userId,
            reportDate: dateOnlyToDb(date),
            text: dto.text || null,
            files: {
              create: uploaded.map((file, index) => ({
                workId,
                uploadedById: userId,
                key: file.key,
                filename: file.filename,
                mime: file.mime,
                size: file.size,
                sortOrder: index,
              })),
            },
          },
          select: { id: true },
        });
        await this.events.record(tx, {
          workId,
          actorId: userId,
          type: WORK_EVENT.REPORT_ADDED,
          data: {
            reportId: report.id,
            reportDate: date,
            filesCount: uploaded.length,
            stageId: stageRef?.id ?? null,
            stageTitle: stageRef?.title ?? null,
          },
        });
        return report.id;
      });
    } catch (e) {
      // отчёт не создан: загруженные объекты никому не принадлежат
      await this.discard(uploaded, bucket);
      throw mapUploadError(e);
    }

    await this.events.notify(ctx, WORK_NOTIFICATION.REPORT_ADDED, {
      title: 'Новый фотоотчёт',
      message:
        `${ctx.actorName} по проекту «${ctx.projectTitle}»: фотоотчёт, фото: ${uploaded.length}` +
        (stage ? `, этап «${stage.title}»` : ''),
      data: { reportId, ...(stage ? { stageId: stage.id } : {}) },
    });
    this.events.count('report_added', ctx.role);

    const row = await this.prisma.workReport.findUniqueOrThrow({
      where: { id: reportId },
      select: REPORT_SELECT,
    });
    return this.present(row, ctx, this.signingMoment());
  }

  /** Удаляет отчёт вместе с файлами. Может только автор. */
  async remove(userId: string, workId: string, reportId: string) {
    const ctx = await this.access.getWritableContext(workId, userId);

    const report = await this.prisma.workReport.findFirst({
      where: { id: reportId, workId },
      select: {
        id: true,
        authorId: true,
        reportDate: true,
        stage: { select: { id: true, title: true } },
        files: { select: { key: true } },
      },
    });
    if (!report) throw new NotFoundException('Report not found');
    if (report.authorId !== userId) {
      throw new ForbiddenException('Удалить отчёт может только его автор');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.workReport.delete({ where: { id: report.id } });
      await this.events.record(tx, {
        workId,
        actorId: userId,
        type: WORK_EVENT.REPORT_REMOVED,
        data: {
          reportDate: dbToDateOnly(report.reportDate),
          filesCount: report.files.length,
          stageTitle: report.stage?.title ?? null,
        },
      });
    });

    // Сначала база, потом хранилище: лишний объект в MinIO безвреднее,
    // чем запись о файле, которого уже нет.
    await this.discard(report.files, this.minio.getPrivateBucketName());

    this.events.count('report_removed', ctx.role);
    return { ok: true };
  }

  /* ───────── helpers ───────── */

  private readField(
    part: Extract<ReportUploadPart, { type: 'field' }>,
    fields: Record<string, string>,
  ) {
    if (!REPORT_FIELDS.has(part.fieldname)) return;
    if (part.valueTruncated) {
      throw new BadRequestException(`Поле ${part.fieldname} слишком длинное`);
    }
    if (typeof part.value !== 'string') {
      throw new BadRequestException(`Поле ${part.fieldname} должно быть строкой`);
    }
    // пустое поле формы означает «не задано»
    if (part.value.trim() === '') return;
    fields[part.fieldname] = part.value;
  }

  /** Текстовые поля проходят ту же проверку class-validator, что и обычные DTO. */
  private async validateFields(fields: Record<string, string>): Promise<WorkReportFieldsDto> {
    const dto = plainToInstance(WorkReportFieldsDto, fields);
    const errors = await validate(dto, { whitelist: true });
    if (errors.length > 0) {
      throw new BadRequestException(errors.flatMap((e) => Object.values(e.constraints ?? {})));
    }
    return dto;
  }

  /** Удаляет объекты из хранилища; сбой удаления не прерывает основное действие. */
  private async discard(files: Array<{ key: string }>, bucket: string) {
    for (const file of files) {
      try {
        await this.minio.deleteObject(file.key, bucket);
      } catch (e) {
        this.logger.warn(
          `Не удалось удалить объект ${bucket}/${file.key}: ${(e as Error)?.message}`,
        );
      }
    }
  }

  /**
   * Момент подписи, округлённый вниз: внутри шага ссылка на файл не
   * меняется, и браузер берёт фото из кэша при обновлении списка.
   */
  private signingMoment(): Date {
    return roundDownTo(new Date(), WORK_LIMITS.FILE_URL_ROUND_MS);
  }

  /**
   * Единственное место, где выдаётся ссылка на файл ведения. Ключ наружу
   * не отдаётся, публичная ссылка (`getPublicUrl`) для этих файлов не
   * используется.
   */
  private async signFile(file: ReportRow['files'][number], signedAt: Date) {
    const url = await this.minio.getPresignedUrl(file.key, WORK_LIMITS.FILE_URL_TTL_SECONDS, {
      bucket: this.minio.getPrivateBucketName(),
      requestDate: signedAt,
      respHeaders: { 'response-cache-control': 'private, max-age=3600' },
    });
    return {
      id: file.id,
      filename: file.filename,
      mime: file.mime,
      size: file.size,
      url,
      urlExpiresAt: new Date(signedAt.getTime() + WORK_LIMITS.FILE_URL_TTL_SECONDS * 1000),
    };
  }

  private async present(row: ReportRow, ctx: WorkContext, signedAt: Date) {
    return {
      id: row.id,
      createdAt: row.createdAt,
      reportDate: dbToDateOnly(row.reportDate),
      text: row.text,
      author: row.author,
      stage: row.stage,
      canDelete: ctx.canWrite && row.authorId === ctx.userId,
      files: await Promise.all(row.files.map((file) => this.signFile(file, signedAt))),
    };
  }
}
