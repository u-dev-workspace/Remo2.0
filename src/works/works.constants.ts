// Константы модуля «Ведение работ».
//
// Статус этапа и тип события хранятся в базе строками, а не enum: новые
// значения не требуют миграции, и реплика со старым кодом не падает,
// прочитав незнакомое значение. Допустимые значения перечислены здесь.

/** Статусы этапа (`WorkStage.status`). */
export const WORK_STAGE_STATUS = {
  PLANNED: 'PLANNED',
  IN_PROGRESS: 'IN_PROGRESS',
  DONE: 'DONE',
} as const;
export type WorkStageStatus = (typeof WORK_STAGE_STATUS)[keyof typeof WORK_STAGE_STATUS];
export const WORK_STAGE_STATUSES: WorkStageStatus[] = Object.values(WORK_STAGE_STATUS);

/**
 * Состояние ведения. В базе не хранится: выводится из статуса назначения
 * (см. `workStateFromAssignment`). Менять ведение можно только в ACTIVE.
 */
export const WORK_STATE = {
  ACTIVE: 'ACTIVE', // назначение принято, работы идут
  COMPLETED: 'COMPLETED', // заказ завершён с этим исполнителем
  TERMINATED: 'TERMINATED', // сотрудничество расторгнуто
} as const;
export type WorkState = (typeof WORK_STATE)[keyof typeof WORK_STATE];

/** Роль участника в ведении. */
export type WorkRole = 'client' | 'contractor';

/** Типы событий ленты (`WorkEvent.type`). */
export const WORK_EVENT = {
  WORK_CREATED: 'WORK_CREATED',
  WORK_UPDATED: 'WORK_UPDATED',
  STAGE_ADDED: 'STAGE_ADDED',
  STAGE_UPDATED: 'STAGE_UPDATED',
  STAGE_STATUS_CHANGED: 'STAGE_STATUS_CHANGED',
  STAGE_REMOVED: 'STAGE_REMOVED',
  STAGES_REORDERED: 'STAGES_REORDERED',
  TASK_ADDED: 'TASK_ADDED',
  TASK_UPDATED: 'TASK_UPDATED',
  TASK_DONE: 'TASK_DONE',
  TASK_REOPENED: 'TASK_REOPENED',
  TASK_REMOVED: 'TASK_REMOVED',
  REPORT_ADDED: 'REPORT_ADDED',
  REPORT_REMOVED: 'REPORT_REMOVED',
  COMMENT: 'COMMENT',
} as const;
export type WorkEventType = (typeof WORK_EVENT)[keyof typeof WORK_EVENT];

/** Значения `Notification.data.kind` для уведомлений о ведении работ. */
export const WORK_NOTIFICATION = {
  CREATED: 'WORK_CREATED',
  UPDATED: 'WORK_UPDATED',
  STAGE_STATUS: 'WORK_STAGE_STATUS',
  REPORT_ADDED: 'WORK_REPORT_ADDED',
  COMMENT: 'WORK_COMMENT',
} as const;
export type WorkNotificationKind = (typeof WORK_NOTIFICATION)[keyof typeof WORK_NOTIFICATION];

/** Первый сегмент ключей MinIO. Закрыт в публичном `GET /files/*`. */
export const WORKS_KEY_PREFIX = 'works';

/** Часовой пояс для «сегодня», если не задан `APP_TIMEZONE`. */
export const DEFAULT_TIMEZONE = 'Asia/Almaty';

export const WORK_LIMITS = {
  ADDRESS_MAX: 300,
  TITLE_MAX: 200,
  COMMENT_MAX: 2000,
  REPORT_TEXT_MAX: 4000,
  /** Столбец Int: 2 147 483 647. Сумма в целых тенге. */
  AMOUNT_MAX: 2_000_000_000,
  STAGES_MAX: 50,
  TASKS_PER_STAGE_MAX: 50,
  /** Файлов в одном отчёте. */
  REPORT_FILES_MAX: 10,
  /** Размер одного файла, как общий лимит multipart в main.ts. */
  FILE_BYTES_MAX: 20 * 1024 * 1024,
  /** Длина сохраняемого имени файла (столбец VARCHAR(191)). */
  FILENAME_MAX: 180,
  FEED_PAGE_DEFAULT: 30,
  FEED_PAGE_MAX: 100,
  REPORTS_PAGE_DEFAULT: 20,
  REPORTS_PAGE_MAX: 50,
  /** Комментарии одного автора подряд в этом окне дают одно уведомление. */
  COMMENT_NOTIFY_WINDOW_MS: 10 * 60 * 1000,
  /** Срок жизни временной ссылки на файл. */
  FILE_URL_TTL_SECONDS: 2 * 60 * 60,
  /**
   * Шаг округления времени подписи. Внутри шага ссылка на файл одна и та
   * же, поэтому браузер не скачивает фото заново при обновлении списка.
   */
  FILE_URL_ROUND_MS: 30 * 60 * 1000,
} as const;
