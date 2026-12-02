import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AssignmentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PrismaCodes } from '../common/prisma-codes';
import { PUBLIC_USER_SELECT } from '../common/selects';
import { WorkAccessService, workRoleOf, type WorkContext } from './work-access.service';
import { WorkEventsService } from './work-events.service';
import {
  WORK_EVENT,
  WORK_LIMITS,
  WORK_NOTIFICATION,
  WORK_STAGE_STATUS,
  WORK_STATE,
  type WorkRole,
  type WorkStageStatus,
  type WorkState,
} from './works.constants';
import {
  dateOnlyToDb,
  dbToDateOnly,
  isWorkOverdue,
  progressOf,
  stageOverdueDays,
  workStateFromAssignment,
} from './works.util';
import type {
  CreateStageDto,
  CreateTaskDto,
  CreateWorkDto,
  ListWorksQueryDto,
  ReorderStagesDto,
  UpdateStageDto,
  UpdateTaskDto,
  UpdateWorkDto,
} from './dto/work.dto';

/* ───────── выборки ───────── */

const STAGE_ORDER = [
  { sortOrder: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.WorkStageOrderByWithRelationInput[];

const TASK_SELECT = {
  id: true,
  title: true,
  sortOrder: true,
  isDone: true,
  doneAt: true,
} satisfies Prisma.WorkTaskSelect;

const STAGE_SELECT = {
  id: true,
  title: true,
  sortOrder: true,
  status: true,
  plannedStartAt: true,
  plannedEndAt: true,
  startedAt: true,
  completedAt: true,
  tasks: {
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: TASK_SELECT,
  },
  _count: { select: { reports: true } },
} satisfies Prisma.WorkStageSelect;

/** Заказ и участники. Пользователи только через PUBLIC_USER_SELECT. */
const PARTIES_SELECT = {
  project: {
    select: {
      id: true,
      title: true,
      status: true,
      clientId: true,
      client: { select: PUBLIC_USER_SELECT },
    },
  },
  assignment: {
    select: {
      id: true,
      status: true,
      conversationId: true,
      contractor: {
        select: { id: true, companyName: true, user: { select: PUBLIC_USER_SELECT } },
      },
    },
  },
} satisfies Prisma.WorkSelect;

const WORK_BASE_SELECT = {
  id: true,
  createdAt: true,
  updatedAt: true,
  address: true,
  plannedStartAt: true,
  plannedEndAt: true,
  agreedAmount: true,
  ...PARTIES_SELECT,
  _count: { select: { reports: true } },
} satisfies Prisma.WorkSelect;

const WORK_DETAIL_SELECT = {
  ...WORK_BASE_SELECT,
  stages: { orderBy: STAGE_ORDER, select: STAGE_SELECT },
} satisfies Prisma.WorkSelect;

/** Для списка этапы нужны только чтобы посчитать прогресс и просрочку. */
const WORK_LIST_SELECT = {
  ...WORK_BASE_SELECT,
  stages: { select: { status: true, plannedEndAt: true } },
} satisfies Prisma.WorkSelect;

type WorkDetailRow = Prisma.WorkGetPayload<{ select: typeof WORK_DETAIL_SELECT }>;
type WorkListRow = Prisma.WorkGetPayload<{ select: typeof WORK_LIST_SELECT }>;
type StageRow = WorkDetailRow['stages'][number];

type Viewer = { role: WorkRole; state: WorkState; today: string };

/* ───────── тексты ───────── */

const STAGE_STATUS_LABEL: Record<WorkStageStatus, string> = {
  PLANNED: 'запланирован',
  IN_PROGRESS: 'в работе',
  DONE: 'завершён',
};

const WORK_FIELD_LABEL: Record<string, string> = {
  address: 'адрес',
  plannedStartAt: 'дата начала',
  plannedEndAt: 'дата окончания',
  agreedAmount: 'сумма',
};

type Changes = Record<string, { from: unknown; to: unknown }>;

/** Какие поля изменились: `{ поле: { from, to } }`. */
function diffFields<T extends Record<string, unknown>>(before: T, after: T): Changes {
  const changes: Changes = {};
  for (const key of Object.keys(after)) {
    if (before[key] !== after[key]) {
      changes[key] = { from: before[key] ?? null, to: after[key] ?? null };
    }
  }
  return changes;
}

function assertDateOrder(start?: string | null, end?: string | null) {
  if (start && end && start > end) {
    throw new BadRequestException('Дата начала не может быть позже даты окончания');
  }
}

/** `undefined` — поле не трогаем, `null` — очищаем. */
function dateToDb(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  return value === null ? null : dateOnlyToDb(value);
}

/**
 * Ведение работ («Проект ремонта»): паспорт объекта, этапы и задачи.
 *
 * Доступ только у клиента заказа и исполнителя назначения, права у них
 * равные. Каждое изменение пишет событие в ленту в той же транзакции.
 */
@Injectable()
export class WorksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkAccessService,
    private readonly events: WorkEventsService,
  ) {}

  /* ───────── ведение ───────── */

  /**
   * Создаёт ведение из принятого назначения. Этапы по умолчанию берутся
   * из услуг заказа. Второе ведение на то же назначение не создастся:
   * `Work.assignmentId` уникален.
   */
  async create(userId: string, dto: CreateWorkDto) {
    const assignment = await this.prisma.projectAssignment.findUnique({
      where: { id: dto.assignmentId },
      select: {
        id: true,
        status: true,
        projectId: true,
        work: { select: { id: true } },
        project: {
          select: {
            clientId: true,
            services: {
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              select: { service: { select: { name: true } } },
            },
          },
        },
        contractor: { select: { userId: true } },
      },
    });
    if (!assignment) throw new NotFoundException('Assignment not found');

    const role = workRoleOf(assignment.project.clientId, assignment.contractor.userId, userId);
    if (!role) throw new ForbiddenException('ACCESS_DENIED');

    if (assignment.status !== AssignmentStatus.ACCEPTED) {
      throw new ConflictException(
        'Вести проект можно после того, как исполнитель принял предложение',
      );
    }
    if (assignment.work) {
      throw new ConflictException('Ведение по этому назначению уже создано');
    }
    assertDateOrder(dto.plannedStartAt, dto.plannedEndAt);

    const stageTitles =
      dto.useServiceTemplate === false
        ? []
        : this.templateTitles(assignment.project.services.map((s) => s.service?.name));

    let workId: string;
    try {
      // Одна вложенная запись: ведение, этапы и первое событие сохраняются вместе.
      const created = await this.prisma.work.create({
        data: {
          projectId: assignment.projectId,
          assignmentId: assignment.id,
          address: dto.address,
          plannedStartAt: dateToDb(dto.plannedStartAt),
          plannedEndAt: dateToDb(dto.plannedEndAt),
          agreedAmount: dto.agreedAmount ?? null,
          createdById: userId,
          stages: {
            create: stageTitles.map((title, index) => ({ title, sortOrder: index })),
          },
          events: {
            create: {
              actorId: userId,
              type: WORK_EVENT.WORK_CREATED,
              data: {
                address: dto.address,
                plannedStartAt: dto.plannedStartAt ?? null,
                plannedEndAt: dto.plannedEndAt ?? null,
                agreedAmount: dto.agreedAmount ?? null,
                stagesFromTemplate: stageTitles.length,
              },
            },
          },
        },
        select: { id: true },
      });
      workId = created.id;
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === PrismaCodes.UNIQUE_VIOLATION
      ) {
        throw new ConflictException('Ведение по этому назначению уже создано');
      }
      throw e;
    }

    const ctx = await this.access.getContext(workId, userId);
    await this.events.notify(ctx, WORK_NOTIFICATION.CREATED, {
      title: 'Начато ведение проекта',
      message: `${ctx.actorName} ведёт проект «${ctx.projectTitle}» в Remo: этапы, сроки и фотоотчёты доступны в разделе «Мои объекты»`,
    });
    this.events.count('work_created', ctx.role);
    return this.detail(ctx);
  }

  /** Мои объекты: ведения, где пользователь клиент заказа или исполнитель назначения. */
  async list(userId: string, query: ListWorksQueryDto) {
    const rows = await this.prisma.work.findMany({
      where: {
        OR: [
          { project: { clientId: userId } },
          { assignment: { contractor: { userId } } },
        ],
        ...(query.projectId ? { projectId: query.projectId } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: WORK_LIST_SELECT,
    });

    const today = this.access.today();
    return rows.map((row) => {
      const viewer: Viewer = {
        role: row.project.clientId === userId ? 'client' : 'contractor',
        state: workStateFromAssignment(row.assignment.status),
        today,
      };
      const stages = row.stages.map((s) => ({
        status: s.status,
        plannedEndAt: dbToDateOnly(s.plannedEndAt),
      }));
      return this.presentSummary(row, stages, viewer);
    });
  }

  /** Ведение целиком: паспорт, участники, этапы с задачами, прогресс. */
  async getOne(userId: string, workId: string) {
    const ctx = await this.access.getContext(workId, userId);
    this.events.count('viewed', ctx.role);
    return this.detail(ctx);
  }

  /** Паспорт объекта: адрес, плановые даты, согласованная сумма. `null` очищает дату или сумму. */
  async update(userId: string, workId: string, dto: UpdateWorkDto) {
    const ctx = await this.access.getWritableContext(workId, userId);

    const current = await this.prisma.work.findUniqueOrThrow({
      where: { id: workId },
      select: { address: true, plannedStartAt: true, plannedEndAt: true, agreedAmount: true },
    });
    const before = {
      address: current.address,
      plannedStartAt: dbToDateOnly(current.plannedStartAt),
      plannedEndAt: dbToDateOnly(current.plannedEndAt),
      agreedAmount: current.agreedAmount,
    };
    const after = {
      address: dto.address ?? before.address,
      plannedStartAt: dto.plannedStartAt === undefined ? before.plannedStartAt : dto.plannedStartAt,
      plannedEndAt: dto.plannedEndAt === undefined ? before.plannedEndAt : dto.plannedEndAt,
      agreedAmount: dto.agreedAmount === undefined ? before.agreedAmount : dto.agreedAmount,
    };
    // сверяем итоговые значения: менять могли только одну из двух дат
    assertDateOrder(after.plannedStartAt, after.plannedEndAt);

    const changes = diffFields(before, after);
    if (Object.keys(changes).length === 0) return this.detail(ctx);

    await this.prisma.$transaction(async (tx) => {
      await tx.work.update({
        where: { id: workId },
        data: {
          address: after.address,
          plannedStartAt: dateToDb(after.plannedStartAt),
          plannedEndAt: dateToDb(after.plannedEndAt),
          agreedAmount: after.agreedAmount,
        },
      });
      await this.events.record(tx, {
        workId,
        actorId: userId,
        type: WORK_EVENT.WORK_UPDATED,
        data: { changes } as Prisma.InputJsonObject,
      });
    });

    const changed = Object.keys(changes).map((key) => WORK_FIELD_LABEL[key] ?? key);
    await this.events.notify(ctx, WORK_NOTIFICATION.UPDATED, {
      title: 'Изменены данные объекта',
      message: `${ctx.actorName} по проекту «${ctx.projectTitle}»: изменено — ${changed.join(', ')}`,
    });
    this.events.count('work_updated', ctx.role);
    return this.detail(ctx);
  }

  /* ───────── этапы ───────── */

  async addStage(userId: string, workId: string, dto: CreateStageDto) {
    const ctx = await this.access.getWritableContext(workId, userId);
    assertDateOrder(dto.plannedStartAt, dto.plannedEndAt);

    const stats = await this.prisma.workStage.aggregate({
      where: { workId },
      _count: { _all: true },
      _max: { sortOrder: true },
    });
    if (stats._count._all >= WORK_LIMITS.STAGES_MAX) {
      throw new BadRequestException(`В ведении не больше ${WORK_LIMITS.STAGES_MAX} этапов`);
    }

    await this.prisma.$transaction(async (tx) => {
      const stage = await tx.workStage.create({
        data: {
          workId,
          title: dto.title,
          sortOrder: (stats._max.sortOrder ?? -1) + 1,
          plannedStartAt: dateToDb(dto.plannedStartAt),
          plannedEndAt: dateToDb(dto.plannedEndAt),
        },
        select: { id: true },
      });
      await this.events.record(tx, {
        workId,
        actorId: userId,
        type: WORK_EVENT.STAGE_ADDED,
        data: { stageId: stage.id, title: dto.title },
      });
    });

    this.events.count('stage_added', ctx.role);
    return this.detail(ctx);
  }

  /** Название и плановые даты этапа. Статус меняется отдельно: `setStageStatus`. */
  async updateStage(userId: string, workId: string, stageId: string, dto: UpdateStageDto) {
    const ctx = await this.access.getWritableContext(workId, userId);
    const stage = await this.findStage(workId, stageId);

    const before = {
      title: stage.title,
      plannedStartAt: dbToDateOnly(stage.plannedStartAt),
      plannedEndAt: dbToDateOnly(stage.plannedEndAt),
    };
    const after = {
      title: dto.title ?? before.title,
      plannedStartAt: dto.plannedStartAt === undefined ? before.plannedStartAt : dto.plannedStartAt,
      plannedEndAt: dto.plannedEndAt === undefined ? before.plannedEndAt : dto.plannedEndAt,
    };
    assertDateOrder(after.plannedStartAt, after.plannedEndAt);

    const changes = diffFields(before, after);
    if (Object.keys(changes).length === 0) return this.detail(ctx);

    await this.prisma.$transaction(async (tx) => {
      await tx.workStage.update({
        where: { id: stage.id },
        data: {
          title: after.title,
          plannedStartAt: dateToDb(after.plannedStartAt),
          plannedEndAt: dateToDb(after.plannedEndAt),
        },
      });
      await this.events.record(tx, {
        workId,
        actorId: userId,
        type: WORK_EVENT.STAGE_UPDATED,
        data: { stageId: stage.id, title: after.title, changes } as Prisma.InputJsonObject,
      });
    });

    this.events.count('stage_updated', ctx.role);
    return this.detail(ctx);
  }

  /**
   * Смена статуса этапа. Фактические даты ставятся сами: начало при
   * первом переходе в работу, окончание при закрытии; возврат в
   * «запланирован» их очищает.
   */
  async setStageStatus(userId: string, workId: string, stageId: string, status: WorkStageStatus) {
    const ctx = await this.access.getWritableContext(workId, userId);
    const stage = await this.findStage(workId, stageId);
    if (stage.status === status) return this.detail(ctx);

    const now = new Date();
    const dates =
      status === WORK_STAGE_STATUS.PLANNED
        ? { startedAt: null, completedAt: null }
        : status === WORK_STAGE_STATUS.IN_PROGRESS
          ? { startedAt: stage.startedAt ?? now, completedAt: null }
          : { startedAt: stage.startedAt ?? now, completedAt: now };

    await this.prisma.$transaction(async (tx) => {
      // условие на прежний статус: вторая сторона могла изменить этап одновременно
      const updated = await tx.workStage.updateMany({
        where: { id: stage.id, workId, status: stage.status },
        data: { status, ...dates },
      });
      if (updated.count !== 1) {
        throw new ConflictException('Этап уже изменён, обновите страницу');
      }
      await this.events.record(tx, {
        workId,
        actorId: userId,
        type: WORK_EVENT.STAGE_STATUS_CHANGED,
        data: { stageId: stage.id, title: stage.title, from: stage.status, to: status },
      });
    });

    await this.events.notify(ctx, WORK_NOTIFICATION.STAGE_STATUS, {
      title: status === WORK_STAGE_STATUS.DONE ? 'Этап завершён' : 'Статус этапа изменён',
      message: `Проект «${ctx.projectTitle}», этап «${stage.title}»: ${STAGE_STATUS_LABEL[status]}`,
      data: { stageId: stage.id },
    });
    this.events.count('stage_status_changed', ctx.role);
    return this.detail(ctx);
  }

  /** Новый порядок этапов. В списке должны быть все этапы ведения, по одному разу. */
  async reorderStages(userId: string, workId: string, dto: ReorderStagesDto) {
    const ctx = await this.access.getWritableContext(workId, userId);

    const stages = await this.prisma.workStage.findMany({
      where: { workId },
      orderBy: STAGE_ORDER,
      select: { id: true },
    });
    const currentIds = stages.map((s) => s.id);
    const known = new Set(currentIds);
    const sameSet =
      dto.stageIds.length === currentIds.length && dto.stageIds.every((id) => known.has(id));
    if (!sameSet) {
      throw new BadRequestException(
        'Список этапов не совпадает с этапами ведения: обновите страницу и повторите',
      );
    }
    if (dto.stageIds.every((id, index) => id === currentIds[index])) return this.detail(ctx);

    await this.prisma.$transaction([
      ...dto.stageIds.map((id, index) =>
        this.prisma.workStage.update({ where: { id }, data: { sortOrder: index } }),
      ),
      this.events.record(this.prisma, {
        workId,
        actorId: userId,
        type: WORK_EVENT.STAGES_REORDERED,
      }),
    ]);

    this.events.count('stages_reordered', ctx.role);
    return this.detail(ctx);
  }

  /** Удаляет этап с задачами. Отчёты этапа остаются в ведении без привязки к этапу. */
  async removeStage(userId: string, workId: string, stageId: string) {
    const ctx = await this.access.getWritableContext(workId, userId);
    const stage = await this.findStage(workId, stageId);

    await this.prisma.$transaction(async (tx) => {
      await tx.workStage.delete({ where: { id: stage.id } });
      await this.events.record(tx, {
        workId,
        actorId: userId,
        type: WORK_EVENT.STAGE_REMOVED,
        data: { title: stage.title },
      });
    });

    this.events.count('stage_removed', ctx.role);
    return this.detail(ctx);
  }

  /* ───────── задачи чек-листа ───────── */

  async addTask(userId: string, workId: string, stageId: string, dto: CreateTaskDto) {
    const ctx = await this.access.getWritableContext(workId, userId);
    const stage = await this.findStage(workId, stageId);

    const stats = await this.prisma.workTask.aggregate({
      where: { stageId: stage.id },
      _count: { _all: true },
      _max: { sortOrder: true },
    });
    if (stats._count._all >= WORK_LIMITS.TASKS_PER_STAGE_MAX) {
      throw new BadRequestException(
        `В этапе не больше ${WORK_LIMITS.TASKS_PER_STAGE_MAX} задач`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const task = await tx.workTask.create({
        data: {
          stageId: stage.id,
          title: dto.title,
          sortOrder: (stats._max.sortOrder ?? -1) + 1,
        },
        select: { id: true },
      });
      await this.events.record(tx, {
        workId,
        actorId: userId,
        type: WORK_EVENT.TASK_ADDED,
        data: { stageId: stage.id, stageTitle: stage.title, taskId: task.id, title: dto.title },
      });
    });

    this.events.count('task_added', ctx.role);
    return this.detail(ctx);
  }

  /** Текст задачи и отметка «выполнено». `isDone` — значение, не переключатель. */
  async updateTask(userId: string, workId: string, taskId: string, dto: UpdateTaskDto) {
    const ctx = await this.access.getWritableContext(workId, userId);
    const task = await this.findTask(workId, taskId);

    const title = dto.title ?? task.title;
    const isDone = dto.isDone ?? task.isDone;
    const titleChanged = title !== task.title;
    const doneChanged = isDone !== task.isDone;
    if (!titleChanged && !doneChanged) return this.detail(ctx);

    const snapshot = { stageId: task.stage.id, stageTitle: task.stage.title, taskId: task.id };

    await this.prisma.$transaction(async (tx) => {
      await tx.workTask.update({
        where: { id: task.id },
        data: {
          title,
          ...(doneChanged
            ? { isDone, doneAt: isDone ? new Date() : null, doneById: isDone ? userId : null }
            : {}),
        },
      });
      if (titleChanged) {
        await this.events.record(tx, {
          workId,
          actorId: userId,
          type: WORK_EVENT.TASK_UPDATED,
          data: { ...snapshot, title, from: task.title },
        });
      }
      if (doneChanged) {
        await this.events.record(tx, {
          workId,
          actorId: userId,
          type: isDone ? WORK_EVENT.TASK_DONE : WORK_EVENT.TASK_REOPENED,
          data: { ...snapshot, title },
        });
      }
    });

    this.events.count('task_updated', ctx.role);
    return this.detail(ctx);
  }

  async removeTask(userId: string, workId: string, taskId: string) {
    const ctx = await this.access.getWritableContext(workId, userId);
    const task = await this.findTask(workId, taskId);

    await this.prisma.$transaction(async (tx) => {
      await tx.workTask.delete({ where: { id: task.id } });
      await this.events.record(tx, {
        workId,
        actorId: userId,
        type: WORK_EVENT.TASK_REMOVED,
        data: { stageId: task.stage.id, stageTitle: task.stage.title, title: task.title },
      });
    });

    this.events.count('task_removed', ctx.role);
    return this.detail(ctx);
  }

  /* ───────── helpers ───────── */

  /** Названия этапов из услуг заказа: без пустых и повторов, в порядке добавления услуг. */
  private templateTitles(names: Array<string | null | undefined>): string[] {
    const seen = new Set<string>();
    const titles: string[] = [];
    for (const name of names) {
      const title = name?.trim().slice(0, WORK_LIMITS.TITLE_MAX);
      if (!title || seen.has(title)) continue;
      seen.add(title);
      titles.push(title);
    }
    return titles.slice(0, WORK_LIMITS.STAGES_MAX);
  }

  /** Этап ищется вместе с ведением: id этапа из чужого ведения даёт 404. */
  private async findStage(workId: string, stageId: string) {
    const stage = await this.prisma.workStage.findFirst({
      where: { id: stageId, workId },
      select: {
        id: true,
        title: true,
        status: true,
        plannedStartAt: true,
        plannedEndAt: true,
        startedAt: true,
      },
    });
    if (!stage) throw new NotFoundException('Stage not found');
    return stage;
  }

  private async findTask(workId: string, taskId: string) {
    const task = await this.prisma.workTask.findFirst({
      where: { id: taskId, stage: { workId } },
      select: {
        id: true,
        title: true,
        isDone: true,
        stage: { select: { id: true, title: true } },
      },
    });
    if (!task) throw new NotFoundException('Task not found');
    return task;
  }

  /** Читает ведение целиком и приводит к виду ответа API. */
  private async detail(ctx: WorkContext) {
    const row = await this.prisma.work.findUnique({
      where: { id: ctx.workId },
      select: WORK_DETAIL_SELECT,
    });
    if (!row) throw new NotFoundException('Work not found');

    const viewer: Viewer = { role: ctx.role, state: ctx.state, today: ctx.today };
    const stages = row.stages.map((stage) => this.presentStage(stage, viewer));
    return {
      ...this.presentSummary(row, stages, viewer),
      stages,
    };
  }

  private presentStage(stage: StageRow, viewer: Viewer) {
    const plannedEndAt = dbToDateOnly(stage.plannedEndAt);
    // просрочка имеет смысл, только пока работы идут
    const overdueDays =
      viewer.state === WORK_STATE.ACTIVE
        ? stageOverdueDays({ status: stage.status, plannedEndAt }, viewer.today)
        : 0;
    return {
      id: stage.id,
      title: stage.title,
      sortOrder: stage.sortOrder,
      status: stage.status,
      plannedStartAt: dbToDateOnly(stage.plannedStartAt),
      plannedEndAt,
      startedAt: stage.startedAt,
      completedAt: stage.completedAt,
      isOverdue: overdueDays > 0,
      overdueDays,
      reportsCount: stage._count.reports,
      tasksTotal: stage.tasks.length,
      tasksDone: stage.tasks.filter((t) => t.isDone).length,
      tasks: stage.tasks,
    };
  }

  /** Общая часть ответа для списка и для страницы ведения. */
  private presentSummary(
    row: WorkListRow | WorkDetailRow,
    stages: Array<{ status: string; plannedEndAt: string | null }>,
    viewer: Viewer,
  ) {
    const plannedEndAt = dbToDateOnly(row.plannedEndAt);
    const progress = progressOf(stages);
    const overdueStagesCount =
      viewer.state === WORK_STATE.ACTIVE
        ? stages.filter((s) => stageOverdueDays(s, viewer.today) > 0).length
        : 0;

    return {
      id: row.id,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      address: row.address,
      plannedStartAt: dbToDateOnly(row.plannedStartAt),
      plannedEndAt,
      agreedAmount: row.agreedAmount,
      state: viewer.state,
      canWrite: viewer.state === WORK_STATE.ACTIVE,
      viewerRole: viewer.role,
      today: viewer.today,
      project: {
        id: row.project.id,
        title: row.project.title,
        status: row.project.status,
      },
      assignment: {
        id: row.assignment.id,
        status: row.assignment.status,
        conversationId: row.assignment.conversationId,
      },
      client: row.project.client,
      contractor: row.assignment.contractor,
      progress,
      overdueStagesCount,
      isOverdue: isWorkOverdue({
        state: viewer.state,
        plannedEndAt,
        today: viewer.today,
        overdueStagesCount,
        stagesTotal: progress.stagesTotal,
        stagesDone: progress.stagesDone,
      }),
      reportsCount: row._count.reports,
    };
  }
}
