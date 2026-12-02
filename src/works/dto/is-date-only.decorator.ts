import { buildMessage, ValidateBy, type ValidationOptions } from 'class-validator';
import { isDateOnly } from '../works.util';

/**
 * Календарная дата строкой `ГГГГ-ММ-ДД`.
 *
 * Поле DTO должно быть типа `string`, не `Date`: глобальный ValidationPipe
 * включает неявное преобразование типов и превратил бы строку в Date по
 * местному времени, сдвинув день.
 */
export function IsDateOnly(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isDateOnly',
      validator: {
        validate: (value): boolean => isDateOnly(value),
        defaultMessage: buildMessage(
          (eachPrefix) => eachPrefix + '$property must be a date in YYYY-MM-DD format',
          options,
        ),
      },
    },
    options,
  );
}
