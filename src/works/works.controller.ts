import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JwtGuard } from '../common/guards/jwt.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { WorksService } from './works.service';
import { WorkEventsService } from './work-events.service';
import {
  CreateCommentDto,
  CreateStageDto,
  CreateTaskDto,
  CreateWorkDto,
  FeedQueryDto,
  ListWorksQueryDto,
  ReorderStagesDto,
  SetStageStatusDto,
  UpdateStageDto,
  UpdateTaskDto,
  UpdateWorkDto,
} from './dto/work.dto';

type JwtUser = { id: string; role?: string };

/**
 * Ведение работ («Проект ремонта»): паспорт объекта, этапы, задачи, лента.
 * Создаётся из принятого назначения. Доступ только клиенту заказа и
 * исполнителю назначения; права проверяются в сервисах.
 *
 * Ответы на изменение этапов и задач возвращают ведение целиком.
 */
@ApiTags('Works')
@ApiBearerAuth('bearerAuth')
@UseGuards(JwtGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Controller('api/v1/works')
export class WorksController {
  constructor(
    private readonly works: WorksService,
    private readonly events: WorkEventsService,
  ) {}

  /* ───────── ведение ───────── */

  @Post()
  @ApiOperation({
    summary: 'Создать ведение из принятого назначения',
    description:
      'Доступно клиенту заказа и исполнителю назначения. Назначение должно быть в статусе ACCEPTED. Этапы по умолчанию создаются из услуг заказа.',
  })
  @ApiForbiddenResponse({ description: 'Пользователь не участник назначения' })
  @ApiConflictResponse({ description: 'Назначение не принято или ведение уже создано' })
  create(@Body() dto: CreateWorkDto, @CurrentUser() user: JwtUser) {
    return this.works.create(user.id, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Мои объекты',
    description: 'Ведения, где пользователь клиент заказа или исполнитель назначения.',
  })
  list(@Query() query: ListWorksQueryDto, @CurrentUser() user: JwtUser) {
    return this.works.list(user.id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Ведение: паспорт, участники, этапы с задачами, прогресс' })
  getOne(@Param('id') id: string, @CurrentUser() user: JwtUser) {
    return this.works.getOne(user.id, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Изменить адрес, плановые даты, согласованную сумму',
    description: 'Дату или сумму можно очистить, передав null.',
  })
  @ApiConflictResponse({ description: 'Ведение только для чтения' })
  update(@Param('id') id: string, @Body() dto: UpdateWorkDto, @CurrentUser() user: JwtUser) {
    return this.works.update(user.id, id, dto);
  }

  /* ───────── этапы ───────── */

  @Post(':id/stages')
  @ApiOperation({ summary: 'Добавить этап' })
  addStage(@Param('id') id: string, @Body() dto: CreateStageDto, @CurrentUser() user: JwtUser) {
    return this.works.addStage(user.id, id, dto);
  }

  @Put(':id/stages/order')
  @ApiOperation({
    summary: 'Изменить порядок этапов',
    description: 'В `stageIds` должны быть все этапы ведения, каждый один раз.',
  })
  reorderStages(
    @Param('id') id: string,
    @Body() dto: ReorderStagesDto,
    @CurrentUser() user: JwtUser,
  ) {
    return this.works.reorderStages(user.id, id, dto);
  }

  @Patch(':id/stages/:stageId')
  @ApiOperation({ summary: 'Изменить название и плановые даты этапа' })
  updateStage(
    @Param('id') id: string,
    @Param('stageId') stageId: string,
    @Body() dto: UpdateStageDto,
    @CurrentUser() user: JwtUser,
  ) {
    return this.works.updateStage(user.id, id, stageId, dto);
  }

  @Post(':id/stages/:stageId/status')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Сменить статус этапа',
    description: 'Фактические даты начала и окончания проставляются автоматически.',
  })
  setStageStatus(
    @Param('id') id: string,
    @Param('stageId') stageId: string,
    @Body() dto: SetStageStatusDto,
    @CurrentUser() user: JwtUser,
  ) {
    return this.works.setStageStatus(user.id, id, stageId, dto.status);
  }

  @Delete(':id/stages/:stageId')
  @ApiOperation({
    summary: 'Удалить этап с задачами',
    description: 'Отчёты этапа остаются в ведении без привязки к этапу.',
  })
  removeStage(
    @Param('id') id: string,
    @Param('stageId') stageId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.works.removeStage(user.id, id, stageId);
  }

  /* ───────── задачи ───────── */

  @Post(':id/stages/:stageId/tasks')
  @ApiOperation({ summary: 'Добавить задачу в чек-лист этапа' })
  addTask(
    @Param('id') id: string,
    @Param('stageId') stageId: string,
    @Body() dto: CreateTaskDto,
    @CurrentUser() user: JwtUser,
  ) {
    return this.works.addTask(user.id, id, stageId, dto);
  }

  @Patch(':id/tasks/:taskId')
  @ApiOperation({ summary: 'Изменить текст задачи или отметку «выполнено»' })
  updateTask(
    @Param('id') id: string,
    @Param('taskId') taskId: string,
    @Body() dto: UpdateTaskDto,
    @CurrentUser() user: JwtUser,
  ) {
    return this.works.updateTask(user.id, id, taskId, dto);
  }

  @Delete(':id/tasks/:taskId')
  @ApiOperation({ summary: 'Удалить задачу' })
  removeTask(
    @Param('id') id: string,
    @Param('taskId') taskId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.works.removeTask(user.id, id, taskId);
  }

  /* ───────── лента ───────── */

  @Get(':id/events')
  @ApiOperation({
    summary: 'Лента событий ведения',
    description: 'Новые сверху. Следующая страница: `cursor` = `nextCursor` из ответа.',
  })
  feed(@Param('id') id: string, @Query() query: FeedQueryDto, @CurrentUser() user: JwtUser) {
    return this.events.feed(user.id, id, query);
  }

  @Post(':id/comments')
  @ApiOperation({ summary: 'Оставить комментарий в ленте' })
  addComment(
    @Param('id') id: string,
    @Body() dto: CreateCommentDto,
    @CurrentUser() user: JwtUser,
  ) {
    return this.events.addComment(user.id, id, dto.text);
  }
}
