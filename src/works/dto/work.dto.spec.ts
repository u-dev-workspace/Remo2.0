import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateCommentDto,
  CreateStageDto,
  CreateWorkDto,
  FeedQueryDto,
  ReorderStagesDto,
  SetStageStatusDto,
  UpdateStageDto,
  UpdateTaskDto,
  UpdateWorkDto,
  WorkReportFieldsDto,
} from './work.dto';

/**
 * Проверка так же, как её делает ValidationPipe в приложении: с неявным
 * преобразованием типов (включено глобально в main.ts) и отбрасыванием
 * неописанных полей.
 */
async function check<T extends object>(cls: new () => T, plain: unknown) {
  const dto = plainToInstance(cls, plain, { enableImplicitConversion: true });
  const errors = await validate(dto, { whitelist: true });
  return { dto, invalid: errors.map((e) => e.property) };
}

describe('Works DTO', () => {
  describe('CreateWorkDto', () => {
    const valid = { assignmentId: 'as_1', address: 'Алматы, ул. Абая, 10' };

    it('принимает минимальный набор полей', async () => {
      expect((await check(CreateWorkDto, valid)).invalid).toEqual([]);
    });

    it('принимает даты, сумму и флаг шаблона', async () => {
      const { dto, invalid } = await check(CreateWorkDto, {
        ...valid,
        plannedStartAt: '2026-12-05',
        plannedEndAt: '2027-02-01',
        agreedAmount: 3_500_000,
        useServiceTemplate: false,
      });
      expect(invalid).toEqual([]);
      // дата остаётся строкой: преобразование в Date сдвинуло бы день
      expect(dto.plannedStartAt).toBe('2026-12-05');
      expect(dto.useServiceTemplate).toBe(false);
    });

    it('обрезает пробелы в адресе, пустой адрес отклоняет', async () => {
      expect((await check(CreateWorkDto, { ...valid, address: '  ул. Абая  ' })).dto.address).toBe(
        'ул. Абая',
      );
      expect((await check(CreateWorkDto, { ...valid, address: '   ' })).invalid).toEqual(['address']);
      expect((await check(CreateWorkDto, { assignmentId: 'as_1' })).invalid).toEqual(['address']);
    });

    it('отклоняет слишком длинный адрес', async () => {
      expect((await check(CreateWorkDto, { ...valid, address: 'я'.repeat(301) })).invalid).toEqual([
        'address',
      ]);
    });

    it.each(['05.12.2026', '2026-02-30', '2026-12-05T00:00:00Z', 20261205])(
      'отклоняет дату %p',
      async (plannedStartAt) => {
        expect((await check(CreateWorkDto, { ...valid, plannedStartAt })).invalid).toEqual([
          'plannedStartAt',
        ]);
      },
    );

    it.each([-1, 1.5, 2_000_000_001, '3500000', '', 'много'])(
      'отклоняет сумму %p: только целое число тенге',
      async (agreedAmount) => {
        expect((await check(CreateWorkDto, { ...valid, agreedAmount })).invalid).toEqual([
          'agreedAmount',
        ]);
      },
    );

    it('строка "false" не превращается в true', async () => {
      expect(
        (await check(CreateWorkDto, { ...valid, useServiceTemplate: 'false' })).invalid,
      ).toEqual(['useServiceTemplate']);
    });

    it('отбрасывает поля, которых нет в DTO', async () => {
      const { dto } = await check(CreateWorkDto, { ...valid, projectId: 'p2', createdById: 'u9' });
      expect(dto).not.toHaveProperty('projectId');
      expect(dto).not.toHaveProperty('createdById');
    });
  });

  describe('UpdateWorkDto', () => {
    it('пустое изменение допустимо', async () => {
      expect((await check(UpdateWorkDto, {})).invalid).toEqual([]);
    });

    it('null очищает даты и сумму', async () => {
      const { dto, invalid } = await check(UpdateWorkDto, {
        plannedStartAt: null,
        plannedEndAt: null,
        agreedAmount: null,
      });
      expect(invalid).toEqual([]);
      expect(dto.plannedStartAt).toBeNull();
      expect(dto.agreedAmount).toBeNull();
    });

    it('адрес нельзя очистить', async () => {
      expect((await check(UpdateWorkDto, { address: null })).invalid).toEqual(['address']);
      expect((await check(UpdateWorkDto, { address: '  ' })).invalid).toEqual(['address']);
    });

    it('сумма проверяется, если передана', async () => {
      expect((await check(UpdateWorkDto, { agreedAmount: 0 })).invalid).toEqual([]);
      expect((await check(UpdateWorkDto, { agreedAmount: -5 })).invalid).toEqual(['agreedAmount']);
    });
  });

  describe('этапы', () => {
    it('название обязательно и обрезается', async () => {
      expect((await check(CreateStageDto, { title: ' Электрика ' })).dto.title).toBe('Электрика');
      expect((await check(CreateStageDto, {})).invalid).toEqual(['title']);
      expect((await check(CreateStageDto, { title: 'я'.repeat(201) })).invalid).toEqual(['title']);
    });

    it('при изменении название нельзя сделать пустым, даты можно очистить', async () => {
      expect((await check(UpdateStageDto, { title: null })).invalid).toEqual(['title']);
      expect((await check(UpdateStageDto, { plannedEndAt: null })).invalid).toEqual([]);
      expect((await check(UpdateStageDto, { plannedEndAt: 'завтра' })).invalid).toEqual([
        'plannedEndAt',
      ]);
    });

    it.each(['PLANNED', 'IN_PROGRESS', 'DONE'])('принимает статус %s', async (status) => {
      expect((await check(SetStageStatusDto, { status })).invalid).toEqual([]);
    });

    it.each(['CANCELLED', 'done', '', undefined])('отклоняет статус %p', async (status) => {
      expect((await check(SetStageStatusDto, { status })).invalid).toEqual(['status']);
    });

    it('порядок: непустой список без повторов', async () => {
      expect((await check(ReorderStagesDto, { stageIds: ['s2', 's1'] })).invalid).toEqual([]);
      expect((await check(ReorderStagesDto, { stageIds: [] })).invalid).toEqual(['stageIds']);
      expect((await check(ReorderStagesDto, { stageIds: ['s1', 's1'] })).invalid).toEqual(['stageIds']);
      expect((await check(ReorderStagesDto, { stageIds: 's1' })).invalid).toEqual(['stageIds']);
      expect((await check(ReorderStagesDto, { stageIds: ['s1', 5] })).invalid).toEqual(['stageIds']);
    });
  });

  describe('задачи', () => {
    it('isDone принимает только настоящее булево значение', async () => {
      expect((await check(UpdateTaskDto, { isDone: true })).dto.isDone).toBe(true);
      expect((await check(UpdateTaskDto, { isDone: false })).dto.isDone).toBe(false);
      expect((await check(UpdateTaskDto, { isDone: 'false' })).invalid).toEqual(['isDone']);
      expect((await check(UpdateTaskDto, { isDone: null })).invalid).toEqual(['isDone']);
      expect((await check(UpdateTaskDto, { isDone: 1 })).invalid).toEqual(['isDone']);
    });

    it('можно менять только текст', async () => {
      const { dto, invalid } = await check(UpdateTaskDto, { title: ' Штробление ' });
      expect(invalid).toEqual([]);
      expect(dto.title).toBe('Штробление');
      expect(dto.isDone).toBeUndefined();
    });
  });

  describe('лента и отчёты', () => {
    it('комментарий: непустой текст до 2000 символов', async () => {
      expect((await check(CreateCommentDto, { text: ' Привет ' })).dto.text).toBe('Привет');
      expect((await check(CreateCommentDto, { text: '  ' })).invalid).toEqual(['text']);
      expect((await check(CreateCommentDto, { text: 'я'.repeat(2001) })).invalid).toEqual(['text']);
    });

    it('limit приходит строкой из адреса и превращается в число', async () => {
      const { dto, invalid } = await check(FeedQueryDto, { limit: '20', cursor: 'e1' });
      expect(invalid).toEqual([]);
      expect(dto.limit).toBe(20);
    });

    it.each(['0', '101', 'abc', '2.5'])('отклоняет limit=%s', async (limit) => {
      expect((await check(FeedQueryDto, { limit })).invalid).toEqual(['limit']);
    });

    it('поля фотоотчёта необязательны, но проверяются', async () => {
      expect((await check(WorkReportFieldsDto, {})).invalid).toEqual([]);
      expect(
        (await check(WorkReportFieldsDto, { stageId: 's1', reportDate: '2026-12-10', text: 'Текст' }))
          .invalid,
      ).toEqual([]);
      expect((await check(WorkReportFieldsDto, { reportDate: '10/12/2026' })).invalid).toEqual([
        'reportDate',
      ]);
      expect((await check(WorkReportFieldsDto, { text: 'я'.repeat(4001) })).invalid).toEqual(['text']);
    });
  });
});
