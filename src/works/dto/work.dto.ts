import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { WORK_LIMITS, WORK_STAGE_STATUSES, type WorkStageStatus } from '../works.constants';
import { IsDateOnly } from './is-date-only.decorator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/**
 * Возвращает значение таким, каким оно пришло в запросе. Глобальный
 * ValidationPipe включает неявное преобразование типов, и без этого
 * строка "false" стала бы `true`, а пустая строка — числом 0.
 */
const raw = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj?.[key];

/*
 * Про `null` в DTO изменения: `@IsOptional()` пропускает и `undefined`, и
 * `null`. Для дат и суммы это нужно: `null` очищает поле. Там, где `null`
 * недопустим (адрес, название), стоит `@ValidateIf(v !== undefined)`.
 */

/* ───────── ведение ───────── */

export class CreateWorkDto {
  @ApiProperty({ description: 'ID принятого назначения (ProjectAssignment в статусе ACCEPTED)' })
  @IsString()
  @IsNotEmpty()
  assignmentId: string;

  @ApiProperty({ description: 'Адрес объекта', maxLength: WORK_LIMITS.ADDRESS_MAX })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(WORK_LIMITS.ADDRESS_MAX)
  address: string;

  @ApiPropertyOptional({ description: 'Плановая дата начала, ГГГГ-ММ-ДД', example: '2026-12-10' })
  @IsOptional()
  @IsDateOnly()
  plannedStartAt?: string;

  @ApiPropertyOptional({ description: 'Плановая дата окончания, ГГГГ-ММ-ДД', example: '2027-02-28' })
  @IsOptional()
  @IsDateOnly()
  plannedEndAt?: string;

  @ApiPropertyOptional({ description: 'Согласованная сумма в целых тенге' })
  @Transform(raw)
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(WORK_LIMITS.AMOUNT_MAX)
  agreedAmount?: number;

  @ApiPropertyOptional({
    description: 'Создать этапы из услуг заказа. По умолчанию true',
    default: true,
  })
  @Transform(raw)
  @IsOptional()
  @IsBoolean()
  useServiceTemplate?: boolean;
}

export class UpdateWorkDto {
  @ApiPropertyOptional({ description: 'Адрес объекта', maxLength: WORK_LIMITS.ADDRESS_MAX })
  @ValidateIf((o: UpdateWorkDto) => o.address !== undefined)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(WORK_LIMITS.ADDRESS_MAX)
  address?: string;

  @ApiPropertyOptional({ description: 'Плановая дата начала, ГГГГ-ММ-ДД; null очищает', nullable: true })
  @IsOptional()
  @IsDateOnly()
  plannedStartAt?: string | null;

  @ApiPropertyOptional({ description: 'Плановая дата окончания, ГГГГ-ММ-ДД; null очищает', nullable: true })
  @IsOptional()
  @IsDateOnly()
  plannedEndAt?: string | null;

  @ApiPropertyOptional({ description: 'Согласованная сумма в целых тенге; null очищает', nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(WORK_LIMITS.AMOUNT_MAX)
  agreedAmount?: number | null;
}

export class ListWorksQueryDto {
  @ApiPropertyOptional({ description: 'Только ведения по этому заказу' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  projectId?: string;
}

/* ───────── этапы ───────── */

export class CreateStageDto {
  @ApiProperty({ description: 'Название этапа', maxLength: WORK_LIMITS.TITLE_MAX })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(WORK_LIMITS.TITLE_MAX)
  title: string;

  @ApiPropertyOptional({ description: 'Плановая дата начала, ГГГГ-ММ-ДД' })
  @IsOptional()
  @IsDateOnly()
  plannedStartAt?: string;

  @ApiPropertyOptional({ description: 'Плановая дата окончания, ГГГГ-ММ-ДД' })
  @IsOptional()
  @IsDateOnly()
  plannedEndAt?: string;
}

export class UpdateStageDto {
  @ApiPropertyOptional({ description: 'Название этапа', maxLength: WORK_LIMITS.TITLE_MAX })
  @ValidateIf((o: UpdateStageDto) => o.title !== undefined)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(WORK_LIMITS.TITLE_MAX)
  title?: string;

  @ApiPropertyOptional({ description: 'Плановая дата начала, ГГГГ-ММ-ДД; null очищает', nullable: true })
  @IsOptional()
  @IsDateOnly()
  plannedStartAt?: string | null;

  @ApiPropertyOptional({ description: 'Плановая дата окончания, ГГГГ-ММ-ДД; null очищает', nullable: true })
  @IsOptional()
  @IsDateOnly()
  plannedEndAt?: string | null;
}

export class SetStageStatusDto {
  @ApiProperty({ enum: WORK_STAGE_STATUSES })
  @IsIn(WORK_STAGE_STATUSES)
  status: WorkStageStatus;
}

export class ReorderStagesDto {
  @ApiProperty({ description: 'ID всех этапов ведения в новом порядке', type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(WORK_LIMITS.STAGES_MAX)
  @ArrayUnique()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  stageIds: string[];
}

/* ───────── задачи ───────── */

export class CreateTaskDto {
  @ApiProperty({ description: 'Текст задачи', maxLength: WORK_LIMITS.TITLE_MAX })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(WORK_LIMITS.TITLE_MAX)
  title: string;
}

export class UpdateTaskDto {
  @ApiPropertyOptional({ description: 'Текст задачи', maxLength: WORK_LIMITS.TITLE_MAX })
  @ValidateIf((o: UpdateTaskDto) => o.title !== undefined)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(WORK_LIMITS.TITLE_MAX)
  title?: string;

  @ApiPropertyOptional({ description: 'Выполнена ли задача (значение, а не переключатель)' })
  @Transform(raw)
  @ValidateIf((o: UpdateTaskDto) => o.isDone !== undefined)
  @IsBoolean()
  isDone?: boolean;
}

/* ───────── лента ───────── */

export class CreateCommentDto {
  @ApiProperty({ description: 'Текст комментария', maxLength: WORK_LIMITS.COMMENT_MAX })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(WORK_LIMITS.COMMENT_MAX)
  text: string;
}

export class FeedQueryDto {
  @ApiPropertyOptional({ description: 'ID последнего полученного события' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  cursor?: string;

  @ApiPropertyOptional({ default: WORK_LIMITS.FEED_PAGE_DEFAULT, maximum: WORK_LIMITS.FEED_PAGE_MAX })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(WORK_LIMITS.FEED_PAGE_MAX)
  limit?: number;
}

/* ───────── отчёты ───────── */

export class ListReportsQueryDto {
  @ApiPropertyOptional({ description: 'Только отчёты этого этапа' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  stageId?: string;

  @ApiPropertyOptional({ description: 'ID последнего полученного отчёта' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  cursor?: string;

  @ApiPropertyOptional({
    default: WORK_LIMITS.REPORTS_PAGE_DEFAULT,
    maximum: WORK_LIMITS.REPORTS_PAGE_MAX,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(WORK_LIMITS.REPORTS_PAGE_MAX)
  limit?: number;
}

/**
 * Текстовые поля multipart-запроса с фотоотчётом. Через ValidationPipe они
 * не проходят (тело читается потоком), сервис проверяет их сам через
 * `validate()`.
 */
export class WorkReportFieldsDto {
  @ApiPropertyOptional({ description: 'ID этапа, к которому относится отчёт' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  stageId?: string;

  @ApiPropertyOptional({ description: 'За какой день отчёт, ГГГГ-ММ-ДД. По умолчанию сегодня' })
  @IsOptional()
  @IsDateOnly()
  reportDate?: string;

  @ApiPropertyOptional({ description: 'Текст отчёта', maxLength: WORK_LIMITS.REPORT_TEXT_MAX })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(WORK_LIMITS.REPORT_TEXT_MAX)
  text?: string;
}
