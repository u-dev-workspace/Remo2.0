import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiForbiddenResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { JwtGuard } from '../common/guards/jwt.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { WorkReportsService } from './work-reports.service';
import { ListReportsQueryDto } from './dto/work.dto';
import { WORK_LIMITS } from './works.constants';

type JwtUser = { id: string; role?: string };

/**
 * Фотоотчёты ведения работ. Доступ только участникам ведения (проверяется
 * в сервисе). Файлы отдаются временными ссылками из приватного бакета.
 */
@ApiTags('Works')
@ApiBearerAuth('bearerAuth')
@UseGuards(JwtGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Controller('api/v1/works/:id/reports')
export class WorkReportsController {
  constructor(private readonly reports: WorkReportsService) {}

  @Get()
  @ApiOperation({
    summary: 'Фотоотчёты ведения',
    description: 'Новые сверху. У каждого файла временная ссылка `url` и срок `urlExpiresAt`.',
  })
  list(
    @Param('id') workId: string,
    @Query() query: ListReportsQueryDto,
    @CurrentUser() user: JwtUser,
  ) {
    return this.reports.list(user.id, workId, query);
  }

  @Post()
  @ApiOperation({
    summary: 'Добавить фотоотчёт',
    description: 'Один multipart-запрос: сначала текстовые поля, затем файлы в поле `files`.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        stageId: { type: 'string', description: 'ID этапа (необязательно)' },
        reportDate: { type: 'string', example: '2026-12-01', description: 'По умолчанию сегодня' },
        text: { type: 'string', maxLength: WORK_LIMITS.REPORT_TEXT_MAX },
        files: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: `JPEG, PNG или WebP; от 1 до ${WORK_LIMITS.REPORT_FILES_MAX} файлов`,
        },
      },
      required: ['files'],
    },
  })
  async create(
    @Param('id') workId: string,
    @CurrentUser() user: JwtUser,
    @Req() req: FastifyRequest,
  ) {
    if (!req.isMultipart()) {
      throw new BadRequestException('Content-Type must be multipart/form-data');
    }
    let opened = false;
    try {
      return await this.reports.create(user.id, workId, () => {
        opened = true;
        return req.parts({
          limits: {
            fileSize: WORK_LIMITS.FILE_BYTES_MAX,
            files: WORK_LIMITS.REPORT_FILES_MAX,
            fields: 10,
            fieldSize: 20_000,
          },
        });
      });
    } catch (e) {
      // Если разбор тела прерван на середине, остаток запроса никто не
      // читает, и соединение повисает. Сбрасываем непрочитанное.
      if (opened) {
        req.raw.unpipe();
        req.raw.resume();
      }
      throw e;
    }
  }

  @Delete(':reportId')
  @ApiOperation({ summary: 'Удалить свой отчёт вместе с файлами' })
  @ApiForbiddenResponse({ description: 'Отчёт добавил другой участник' })
  remove(
    @Param('id') workId: string,
    @Param('reportId') reportId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.reports.remove(user.id, workId, reportId);
  }
}
