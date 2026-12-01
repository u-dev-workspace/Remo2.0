// src/uploads/uploads.controller.ts
import {
    Body,
    Controller,
    ForbiddenException,
    Get,
    NotFoundException,
    Post,
    Req,
    UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { UploadsService } from './uploads.service';
import { JwtGuard } from '../common/guards/jwt.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { PresignUploadDto } from './dto/presign-upload.dto';

@Controller('api/v1/uploads')
@UseGuards(JwtGuard, RolesGuard) // только авторизованные
export class UploadsController {
    constructor(
        private uploads: UploadsService,
        private prisma: PrismaService,
    ) {}

    // Диагностика подключения к хранилищу: только для администратора,
    // ответ раскрывает адрес хранилища.
    @Get('test')
    @Roles(UserRole.ADMIN)
    async testConnection() {
        try {
            const res = this.uploads['s3'].config.endpoint; // ✅ не вызываем как функцию
            return { status: 'ok', endpoint: res };
        } catch (e) {
            console.error('Connection failed:', e);
            throw new Error('Connection failed');
        }
    }

    @Post('presign')
    async presign(@Body() body: PresignUploadDto, @Req() req: any) {
        // Ссылку на загрузку в папку проекта получает только его владелец.
        const project = await this.prisma.project.findUnique({
            where: { id: body.projectId },
            select: { clientId: true },
        });
        if (!project) throw new NotFoundException('Project not found');
        if (req.user?.role !== UserRole.ADMIN && project.clientId !== req.user?.id) {
            throw new ForbiddenException('You are not the owner of this project');
        }

        return this.uploads.createPresignedPut(body.projectId, body.mime, body.sizeBytes, body.ext);
    }
}
