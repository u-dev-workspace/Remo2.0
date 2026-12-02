/**
 * Первые сегменты ключей MinIO, которые нельзя отдавать через публичный
 * маршрут `GET /files/*`. Файлы ведения работ лежат в отдельном приватном
 * бакете, так что этот запрет — вторая линия защиты: он не даст отдать
 * такой ключ, даже если объект по ошибке окажется в общем бакете.
 */
export const PRIVATE_KEY_PREFIXES: readonly string[] = ['works'];

/** MinIO не принимает имена объектов длиннее 1024 символов. */
const MAX_KEY_LENGTH = 1024;

/** Управляющие символы и обратный слэш в ключах не используются. */
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\\]/;

/**
 * Приводит ключ из адреса `/files/<ключ>` к каноническому виду.
 *
 * Возвращает `null`, если ключ нельзя отдавать публично: он пустой,
 * содержит пустые сегменты, `.` или `..`, или начинается с приватного
 * префикса. В MinIO нужно передавать именно возвращённое значение, а не
 * исходную строку: так проверяется тот же ключ, который будет прочитан.
 *
 * На вход ожидается уже раскодированный параметр маршрута (Fastify
 * раскодирует `%2F` и подобное один раз).
 */
export function toPublicObjectKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_KEY_LENGTH) return null;
  if (FORBIDDEN_CHARS.test(raw)) return null;

  const key = raw.replace(/^\/+/, '');
  if (key.length === 0) return null;

  const segments = key.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;

  // Сравнение без учёта регистра, хвостовых точек и пробелов: на части
  // файловых систем `Works`, `works.` и `works ` указывают на тот же каталог.
  const first = segments[0].trim().replace(/[. ]+$/, '').toLowerCase();
  if (PRIVATE_KEY_PREFIXES.includes(first)) return null;

  return key;
}
