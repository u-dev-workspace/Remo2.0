import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiBearerAuth,
  ApiConsumes,
  ApiBody,
  ApiQuery, ApiProperty,
} from '@nestjs/swagger';
import { ProjectsService } from './projects.service';
import { CreateProjectDto } from './dto/create-project.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { AddAttachmentDto } from './dto/add-attachment.dto';
import { JwtGuard } from '../common/guards/jwt.guard';
import { ProjectOwnerGuard } from '../common/guards/project-owner.guard';
import { ProjectsListQueryDto } from './dto/projects-list.dto';
import { IsEnum } from 'class-validator';
import { ProjectStatus } from '@prisma/client';


export class ChangeProjectStatusDto {
  @ApiProperty({ enum: ProjectStatus })
  @IsEnum(ProjectStatus)
  status: ProjectStatus;
}
@ApiTags('Project') // ← появится группа в Swagger
@ApiBearerAuth('bearerAuth')
@Controller('projects')
export class ProjectsController {
  constructor(private readonly service: ProjectsService) {}

  // В реальном проекте бери clientId из auth (req.user.sub)
  @UseGuards(JwtGuard)
  @Post()
  @ApiOperation({ summary: 'Создать проект' })
  @ApiCreatedResponse({ description: 'Проект создан' })
  async create(@Body() dto: CreateProjectDto, @Req() req: any) {
    const userId = req.user?.id;
    return this.service.create(userId, dto);
  }

  @Get(':projectId')
  @ApiOperation({ summary: 'Получить проект' })
  @ApiOkResponse()
  async getOne(@Param('projectId') projectId: string) {
    return this.service.findOne(projectId);
  }
  @UseGuards(JwtGuard)
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true }))
    dto: UpdateProjectDto,
    @Req() req: any,
  ) {
    return this.service.update(id, dto, req.user?.id);
  }
  @UseGuards(JwtGuard, ProjectOwnerGuard)
  @Delete(':projectId')
  @ApiOperation({ summary: 'Удалить проект' })
  @ApiOkResponse()
  async remove(@Param('projectId') projectId: string) {
    return this.service.remove(projectId);
  }

  // -------- Upload (multipart) --------
  @UseGuards(JwtGuard, ProjectOwnerGuard)
  @Post(':projectId/attachments/upload')
  @ApiOperation({
    summary: 'Загрузить картинку как вложение (сохраняет файл на диск)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        sortOrder: { type: 'integer', example: 0 },
      },
      required: ['file'],
    },
  })
  async uploadAttachment(
    @Param('projectId') projectId: string,
    @Req() req: any,
  ) {
    // userId лучше брать из auth: req.user.sub / req.user.id
    const userId = req?.user?.sub ?? req?.user?.id ?? 'anonymous';
    return this.service.uploadAttachment(projectId, userId, req);
  }

  @Get(':projectId/attachments')
  listAttachments(@Param('projectId') projectId: string) {
    return this.service.listAttachments(projectId);
  }
  @UseGuards(JwtGuard, ProjectOwnerGuard)
  @Patch(':projectId/cover/:attachmentId')
  setCover(
    @Param('projectId') projectId: string,
    @Param('attachmentId') attachmentId: string,
  ) {
    return this.service.setCover(projectId, attachmentId);
  }
  @UseGuards(JwtGuard, ProjectOwnerGuard)
  @Delete(':projectId/attachments/:attachmentId')
  deleteAttachment(
    @Param('projectId') projectId: string,
    @Param('attachmentId') attachmentId: string,
  ) {
    return this.service.deleteAttachment(projectId, attachmentId);
  }


  @UseGuards(JwtGuard)
  @Get()
  async list(
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: ProjectsListQueryDto,
    @Req() req: any,
  ) {
    const userId = req.user?.id ?? null;
    return this.service.listProjects({ ...query, userId }); // ← один аргумент
  }
  @UseGuards(JwtGuard, ProjectOwnerGuard)
  @Post(':projectId/files')
  @ApiOperation({ summary: 'Upload non-image file (document) to project' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        sortOrder: { type: 'integer', nullable: true },
      },
      required: ['file'],
    },
  })
  async uploadProjectFile(
    @Param('projectId') projectId: string,
    @Req() req: any,
  ) {
    const userId = req?.user?.id;
    return this.service.uploadFile(projectId, userId, req);
  }

  // Список ТОЛЬКО документов (без image/*)

  @Get(':projectId/files')
  @ApiOperation({ summary: 'List project files (non-image attachments)' })
  listProjectFiles(@Param('projectId') projectId: string) {
    return this.service.listFiles(projectId);
  }
  @UseGuards(JwtGuard, ProjectOwnerGuard)
  @Patch(':projectId/status')
  @ApiOperation({ summary: 'Смена статуса проекта' })
  async changeStatus(
    @Param('projectId') projectId: string,
    @Body() dto: ChangeProjectStatusDto,
    @Req() req: any,
  ) {
    const userId = req.user?.id;
    return this.service.changeStatus(projectId, dto.status, userId);
  }
  @UseGuards(JwtGuard)
  @Post(':projectId/views')
  @ApiOperation({
    summary: 'Зарегистрировать просмотр проекта (учитывается только 1 раз на пользователя/устройство)',
  })
  async registerView(
    @Param('projectId') projectId: string,
    @Req() req: any,
  ) {
    const userId = req.user?.id ?? null;

    // ip из заголовков или из req.ip
    const xff = req.headers['x-forwarded-for'] as string | undefined;
    const ip = xff?.split(',')[0]?.trim() || req.ip || null;

    const userAgent = (req.headers['user-agent'] as string | undefined) || null;

    return this.service.registerViewOnce(projectId, {
      userId,
      ip,
      userAgent,
    });
  }
}
