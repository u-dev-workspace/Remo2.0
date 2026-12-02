import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MetricsService } from '../common/metrics/metrics.service';
import { PUBLIC_USER_SELECT } from '../common/selects';
import { WorkAccessService, workRoleOf, type WorkContext } from './work-access.service';
import {
  WORK_EVENT,
  WORK_LIMITS,
  WORK_NOTIFICATION,
  type WorkEventType,
  type WorkNotificationKind,
  type WorkRole,
} from './works.constants';
import type { FeedQueryDto } from './dto/work.dto';

const EVENT_SELECT = {
  id: true,
  type: true,
  createdAt: true,
  text: true,
  data: true,
  actorId: true,
  actor: { select: PUBLIC_USER_SELECT },
} satisfies Prisma.WorkEventSelect;

type EventRow = Prisma.WorkEventGetPayload<{ select: typeof EVENT_SELECT }>;

/** Клиент базы или клиент транзакции: событие пишется тем же, чем и изменение. */
type EventWriter = Pick<Prisma.TransactionClient, 'workEvent'>;

export type WorkEventInput = {
  workId: string;
  actorId: string;
  type: WorkEventType;
  /** Текст комментария. */
  text?: string;
  /** Снимок для показа в ленте: id и названия, «было» и «стало». */
  data?: Prisma.InputJsonObject;
};

/** Действия для счётчика `work_actions_total`. */
export type WorkAction =
  | 'viewed'
  | 'work_created'
  | 'work_updated'
  | 'stage_added'
  | 'stage_updated'
  | 'stage_status_changed'
  | 'stage_removed'
  | 'stages_reordered'
  | 'task_added'
  | 'task_updated'
  | 'task_removed'
  | 'report_added'
  | 'report_removed'
  | 'comment_added';

/**
 * Лента событий ведения: запись на каждое изменение, комментарии
 * участников, уведомления второй стороне и счётчики действий.
 */
@Injectable()
export class WorkEventsService {
  private readonly logger = new Logger(WorkEventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkAccessService,
    private readonly notifications: NotificationsService,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Записывает событие. Передавайте клиент транзакции, чтобы событие
   * сохранялось вместе с изменением. Метод не async намеренно: он
   * возвращает запрос Prisma, который можно положить и в `$transaction([...])`.
   */
  record(db: EventWriter, input: WorkEventInput) {
    return db.workEvent.create({
      data: {
        workId: input.workId,
        actorId: input.actorId,
        type: input.type,
        text: input.text ?? null,
        ...(input.data ? { data: input.data } : {}),
      },
      select: { id: true },
    });
  }

  /** Лента: новые события сверху, постранично по курсору. */
  async feed(userId: string, workId: string, query: FeedQueryDto) {
    const ctx = await this.access.getContext(workId, userId);
    const limit = query.limit ?? WORK_LIMITS.FEED_PAGE_DEFAULT;

    const rows = await this.prisma.workEvent.findMany({
      where: { workId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      select: EVENT_SELECT,
    });

    const page = rows.slice(0, limit);
    return {
      items: page.map((row) => this.present(row, ctx)),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  /** Комментарий участника. Не редактируется и не удаляется: лента это журнал. */
  async addComment(userId: string, workId: string, text: string) {
    const ctx = await this.access.getWritableContext(workId, userId);

    // Несколько комментариев подряд от одного автора — одно уведомление,
    // иначе вторая сторона получает по уведомлению на каждую строку.
    const recent = await this.prisma.workEvent.findFirst({
      where: {
        workId,
        actorId: userId,
        type: WORK_EVENT.COMMENT,
        createdAt: { gte: new Date(Date.now() - WORK_LIMITS.COMMENT_NOTIFY_WINDOW_MS) },
      },
      select: { id: true },
    });

    const event = await this.prisma.workEvent.create({
      data: { workId, actorId: userId, type: WORK_EVENT.COMMENT, text },
      select: EVENT_SELECT,
    });

    if (!recent) {
      const excerpt = text.length > 140 ? `${text.slice(0, 140)}…` : text;
      await this.notify(ctx, WORK_NOTIFICATION.COMMENT, {
        title: 'Новый комментарий по объекту',
        message: `${ctx.actorName} по проекту «${ctx.projectTitle}»: ${excerpt}`,
      });
    }

    this.count('comment_added', ctx.role);
    return this.present(event, ctx);
  }

  /**
   * Уведомление второй стороне. Вызывается после сохранения изменения;
   * сбой уведомления само действие не ломает.
   *
   * В `data` нет `conversationId`: по нему веб открыл бы чат, а не ведение.
   */
  async notify(
    ctx: WorkContext,
    kind: WorkNotificationKind,
    opts: { title: string; message: string; data?: Record<string, unknown> },
  ) {
    if (!ctx.otherUserId) return;
    try {
      await this.notifications.createInfo(ctx.otherUserId, {
        title: opts.title,
        message: opts.message,
        data: { ...opts.data, kind, workId: ctx.workId, projectId: ctx.projectId },
      });
    } catch (e) {
      this.logger.warn(
        `Не удалось создать уведомление ${kind} по ведению ${ctx.workId}: ${(e as Error)?.message}`,
      );
    }
  }

  /** Счётчик действий по ролям: видно, обновляют ли исполнители ход работ и заходят ли клиенты. */
  count(action: WorkAction, role: WorkRole) {
    this.metrics.workActionsTotal.inc({ action, role });
  }

  private present(row: EventRow, ctx: WorkContext) {
    return {
      id: row.id,
      type: row.type,
      createdAt: row.createdAt,
      text: row.text,
      data: row.data,
      actor: row.actor,
      actorRole: row.actorId
        ? workRoleOf(ctx.clientUserId, ctx.contractorUserId, row.actorId)
        : null,
    };
  }
}
