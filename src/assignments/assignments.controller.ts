import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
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
import { AssignmentsService } from './assignments.service';
import {
  CreateAssignmentDto,
  ListAssignmentsQueryDto,
  ReleaseAssignmentDto,
} from './dto/create-assignment.dto';

type JwtUser = { id: string; role?: string };

/**
 * Выбор исполнителя по проекту (заказу).
 * Клиент предлагает → исполнитель принимает или отклоняет → проект в работе.
 * Права проверяются в сервисе: владелец проекта или адресат предложения.
 */
@ApiTags('Assignments')
@ApiBearerAuth('bearerAuth')
@UseGuards(JwtGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Controller('api/v1/assignments')
export class AssignmentsController {
  constructor(private readonly service: AssignmentsService) {}

  @Get()
  @ApiOperation({
    summary: 'Назначения по проекту',
    description: 'Клиент проекта видит все назначения, исполнитель — только свои.',
  })
  list(@Query() query: ListAssignmentsQueryDto, @CurrentUser() user: JwtUser) {
    return this.service.listForProject(user.id, query.projectId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Назначение по id (только для его участников)' })
  getOne(@Param('id') id: string, @CurrentUser() user: JwtUser) {
    return this.service.getOne(user.id, id);
  }

  @Post()
  @ApiOperation({
    summary: 'Клиент предлагает исполнителю взять проект',
    description:
      'Нужна переписка с этим исполнителем по проекту. Проект должен быть в статусе OPEN или IN_TALK.',
  })
  @ApiForbiddenResponse({ description: 'Проект принадлежит другому клиенту' })
  @ApiConflictResponse({ description: 'По проекту уже есть активное назначение' })
  propose(@Body() dto: CreateAssignmentDto, @CurrentUser() user: JwtUser) {
    return this.service.propose(user.id, dto.projectId, dto.contractorId);
  }

  @Post(':id/accept')
  @HttpCode(200)
  @ApiOperation({ summary: 'Исполнитель принимает предложение: проект переходит в IN_PROGRESS' })
  accept(@Param('id') id: string, @CurrentUser() user: JwtUser) {
    return this.service.accept(user.id, id);
  }

  @Post(':id/decline')
  @HttpCode(200)
  @ApiOperation({ summary: 'Исполнитель отклоняет предложение' })
  decline(@Param('id') id: string, @CurrentUser() user: JwtUser) {
    return this.service.decline(user.id, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Клиент отзывает предложение, пока исполнитель не ответил' })
  cancel(@Param('id') id: string, @CurrentUser() user: JwtUser) {
    return this.service.cancel(user.id, id);
  }

  @Post(':id/release')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Расторгнуть сотрудничество после принятия',
    description: 'Доступно обеим сторонам. Проект возвращается в OPEN.',
  })
  release(
    @Param('id') id: string,
    @Body() dto: ReleaseAssignmentDto,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.release(user.id, id, dto.reason);
  }
}
