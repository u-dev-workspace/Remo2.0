// src/attachment-router/attachment-router.controller.ts
import { Controller, Get, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AttachmentRouterService } from './attachment-router.service';
import { SkipThrottle } from '@nestjs/throttler';
import { toPublicObjectKey } from '../common/storage/public-object-key';

@Controller('files')
export class AttachmentRouterController {
  constructor(private readonly attachmentRouter: AttachmentRouterService) {}

  // Покрывает все пути после /files/*
  @Get('*')
  @SkipThrottle()
  async serve(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const params = (req.params || {}) as any;

    // В зависимости от адаптера это может быть params['*'] или params['0'].
    // Для /files/projects/... параметр равен 'projects/...'.
    // Маршрут публичный, поэтому приватные префиксы (файлы ведения работ)
    // и ключи с подозрительным путём сюда не проходят: ответ тот же, что
    // и для отсутствующего файла.
    const objectKey = toPublicObjectKey(params['*'] ?? params['0']);
    if (!objectKey) {
      return res.status(404).send({ message: 'File not found' });
    }

    return this.attachmentRouter.serveObject(objectKey, res);
  }
}
