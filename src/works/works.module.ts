import { Module } from '@nestjs/common';
import { MinioModule } from '../minio/minio.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { WorkAccessService } from './work-access.service';
import { WorkEventsService } from './work-events.service';
import { WorkReportsController } from './work-reports.controller';
import { WorkReportsService } from './work-reports.service';
import { WorksController } from './works.controller';
import { WorksService } from './works.service';

// PrismaService и MetricsService приходят из глобальных модулей:
// добавлять их в providers не нужно (иначе создаётся ещё один пул соединений).
@Module({
  imports: [NotificationsModule, MinioModule],
  controllers: [WorksController, WorkReportsController],
  providers: [WorkAccessService, WorkEventsService, WorksService, WorkReportsService],
})
export class WorksModule {}
