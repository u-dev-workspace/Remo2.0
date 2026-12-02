// Чистые функции модуля «Ведение работ»: даты без времени, состояние,
// просрочка, прогресс, проверка файла. Без обращений к базе и хранилищу.
import { AssignmentStatus } from '@prisma/client';
import {
  DEFAULT_TIMEZONE,
  WORK_LIMITS,
  WORK_STAGE_STATUS,
  WORK_STATE,
  type WorkState,
} from './works.constants';

/* ───────── даты без времени ─────────
 *
 * Плановые даты и дата отчёта — календарные дни. В API это строка
 * `ГГГГ-ММ-ДД`, в базе столбец DATE. Prisma читает и пишет его как Date в
 * полночь UTC, поэтому переводить нужно строго через UTC: Date, собранный
 * из местного времени (`new Date()`, `new Date(y, m, d)`), сдвинул бы день.
 */

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Строка вида `2026-12-01`, обозначающая существующий день. */
export function isDateOnly(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_ONLY_RE.exec(value);
  if (!m) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  // 2026-02-30 разбирается как 2 марта: сверяем с исходной строкой
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** `2026-12-01` → значение для столбца DATE. */
export function dateOnlyToDb(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

/** Значение столбца DATE → `2026-12-01`. */
export function dbToDateOnly(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

/** Часовой пояс из настроек; неизвестное значение заменяется поясом по умолчанию. */
export function resolveTimeZone(timeZone?: string | null): string {
  const candidate = timeZone?.trim();
  if (!candidate) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/** Сегодняшний день в заданном часовом поясе, `ГГГГ-ММ-ДД`. */
export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

/** Число дней от `from` до `to` (обе даты `ГГГГ-ММ-ДД`). */
export function daysBetween(from: string, to: string): number {
  return Math.round((dateOnlyToDb(to).getTime() - dateOnlyToDb(from).getTime()) / DAY_MS);
}

/* ───────── состояние, просрочка, прогресс ───────── */

/**
 * Состояние ведения по статусу назначения. Принятое назначение — работы
 * идут. Завершённое — заказ закрыт с этим исполнителем. Всё остальное
 * (расторгнуто и любые неожиданные значения) — только чтение.
 */
export function workStateFromAssignment(status: AssignmentStatus | string): WorkState {
  if (status === AssignmentStatus.ACCEPTED) return WORK_STATE.ACTIVE;
  if (status === AssignmentStatus.COMPLETED) return WORK_STATE.COMPLETED;
  return WORK_STATE.TERMINATED;
}

/**
 * На сколько дней просрочен этап: плановая дата окончания раньше
 * сегодняшней, а этап не закрыт. 0, если просрочки нет.
 */
export function stageOverdueDays(
  stage: { status: string; plannedEndAt: string | null },
  today: string,
): number {
  if (stage.status === WORK_STAGE_STATUS.DONE) return 0;
  if (!stage.plannedEndAt || stage.plannedEndAt >= today) return 0;
  return daysBetween(stage.plannedEndAt, today);
}

/** Прогресс: доля закрытых этапов. */
export function progressOf(stages: Array<{ status: string }>) {
  const stagesTotal = stages.length;
  const stagesDone = stages.filter((s) => s.status === WORK_STAGE_STATUS.DONE).length;
  const percent = stagesTotal === 0 ? 0 : Math.round((stagesDone / stagesTotal) * 100);
  return { stagesTotal, stagesDone, percent };
}

/**
 * Просрочено ли ведение в целом: есть просроченный этап, либо общий
 * плановый срок прошёл, а не все этапы закрыты. Считается только для
 * идущих работ.
 */
export function isWorkOverdue(input: {
  state: WorkState;
  plannedEndAt: string | null;
  today: string;
  overdueStagesCount: number;
  stagesTotal: number;
  stagesDone: number;
}): boolean {
  if (input.state !== WORK_STATE.ACTIVE) return false;
  if (input.overdueStagesCount > 0) return true;
  if (!input.plannedEndAt || input.plannedEndAt >= input.today) return false;
  const allDone = input.stagesTotal > 0 && input.stagesDone === input.stagesTotal;
  return !allDone;
}

/* ───────── файлы ───────── */

export type SniffedImage = {
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  ext: 'jpg' | 'png' | 'webp';
};

/**
 * Определяет тип изображения по первым байтам. Заявленным клиентом
 * `Content-Type` и расширению не доверяем: по ним файл потом отдаётся.
 */
export function sniffImage(buffer: Buffer): SniffedImage | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

/** Имя файла для показа: без путей и управляющих символов, ограниченной длины. */
export function cleanFilename(name: string | undefined | null, fallback: string): string {
  const base = (name ?? '')
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return (base || fallback).slice(0, WORK_LIMITS.FILENAME_MAX);
}

/** Округляет момент вниз до шага `stepMs`. */
export function roundDownTo(date: Date, stepMs: number): Date {
  return new Date(Math.floor(date.getTime() / stepMs) * stepMs);
}
