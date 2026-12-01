import type { Notification } from '@prisma/client';
import type { AlertDecision } from './dto/respond-alert.dto';

/**
 * Событие «пользователь отвечает на алерт (принять / отклонить)».
 *
 * Бросается из NotificationsService.respondToAlert ДО смены статуса уведомления,
 * через emitAsync. Модуль, который создал алерт, подписывается и выполняет
 * своё действие (например, принимает назначение исполнителя).
 *
 * Подписчик должен быть объявлен с `{ suppressErrors: false }`: тогда его
 * исключение дойдёт до клиента, а уведомление останется необработанным.
 * Чей это алерт, подписчик определяет по полю `notification.data.kind`.
 */
export const ALERT_RESPONDING_EVENT = 'notification.alert.responding';

export type AlertRespondingEvent = {
  notification: Notification;
  userId: string;
  decision: AlertDecision;
};
