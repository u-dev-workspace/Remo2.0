// src/minio/minio.service.ts
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client } from 'minio';
import { Readable } from 'stream';
import { randomUUID } from 'crypto';

/** Параметры временной ссылки на скачивание. */
export type PresignOptions = {
  /** Бакет; по умолчанию основной. */
  bucket?: string;
  /** Заголовки ответа, которые MinIO подставит при отдаче (например, `response-cache-control`). */
  respHeaders?: Record<string, string>;
  /**
   * Момент, от которого считается подпись. Если округлять его, ссылка на
   * один и тот же объект не меняется от запроса к запросу, и браузер
   * берёт файл из кэша.
   */
  requestDate?: Date;
};

@Injectable()
export class MinioService implements OnModuleInit {
  private readonly logger = new Logger(MinioService.name);
  private readonly bucket: string;
  private readonly privateBucket: string;

  constructor(
    @Inject('MINIO_CLIENT') private readonly minio: Client,
    private readonly configService: ConfigService,
  ) {
    // ВАЖНО: бакет "remo"
    this.bucket = this.configService.get<string>('MINIO_BUCKET') ?? 'remo';
    // Приватные файлы (ведение работ) лежат отдельно: основной бакет
    // отдаётся через публичный GET /files/* и может быть открыт на чтение
    // на стороне хранилища.
    this.privateBucket =
      this.configService.get<string>('MINIO_PRIVATE_BUCKET') ?? 'remo-private';
  }

  async onModuleInit() {
    for (const bucket of new Set([this.bucket, this.privateBucket])) {
      await this.ensureBucket(bucket);
    }
  }

  private async ensureBucket(bucket: string) {
    try {
      const exists = await this.minio.bucketExists(bucket);
      if (!exists) {
        await this.minio.makeBucket(bucket, '');
        this.logger.log(`Created MinIO bucket "${bucket}"`);
      } else {
        this.logger.log(`MinIO bucket "${bucket}" already exists`);
      }
    } catch (e) {
      this.logger.error(
        `Failed to init MinIO bucket "${bucket}": ${(e as any)?.message}`,
      );
    }
  }

  getBucketName(): string {
    return this.bucket;
  }

  /** Бакет для файлов, которые отдаются только по временным ссылкам. */
  getPrivateBucketName(): string {
    return this.privateBucket;
  }

  generateObjectName(prefix: string, ext?: string): string {
    const ts = Date.now();
    const uuid = randomUUID();
    const safePrefix = prefix.replace(/^\//, '').replace(/\/$/, '');
    const safeExt = ext ? ext.replace(/^\./, '') : undefined;

    if (safeExt) {
      return `${safePrefix}/${ts}-${uuid}.${safeExt}`;
    }
    return `${safePrefix}/${ts}-${uuid}`;
  }

  async uploadBuffer(
    objectName: string,
    buffer: Buffer,
    mimeType: string,
    bucket: string = this.bucket,
  ): Promise<string> {
    this.logger.debug(
      `Upload buffer to MinIO: ${bucket}/${objectName} (${mimeType})`,
    );

    await this.minio.putObject(bucket, objectName, buffer, undefined, {
      'Content-Type': mimeType,
    });

    return objectName;
  }

  async uploadStream(
    objectName: string,
    stream: Readable,
    size: number,
    mimeType: string,
  ): Promise<string> {
    this.logger.debug(
      `Upload stream to MinIO: ${this.bucket}/${objectName} (${mimeType}, size=${size})`,
    );

    await this.minio.putObject(this.bucket, objectName, stream, size, {
      'Content-Type': mimeType,
    });

    return objectName;
  }

  async getObjectStream(objectName: string): Promise<Readable> {
    this.logger.debug(
      `Get object from MinIO: ${this.bucket}/${objectName}`,
    );
    return this.minio.getObject(this.bucket, objectName);
  }

  async statObject(objectName: string) {
    this.logger.debug(
      `Stat object from MinIO: ${this.bucket}/${objectName}`,
    );
    return this.minio.statObject(this.bucket, objectName);
  }

  async getPresignedUrl(
    objectName: string,
    expirySeconds = 3600,
    options: PresignOptions = {},
  ): Promise<string> {
    const bucket = options.bucket ?? this.bucket;
    this.logger.debug(
      `Generate presigned URL for ${bucket}/${objectName} (exp=${expirySeconds}s)`,
    );

    return this.minio.presignedGetObject(
      bucket,
      objectName,
      expirySeconds,
      options.respHeaders ?? {},
      options.requestDate,
    );
  }

  async getPublicUrl(objectName: string): Promise<string> {
    const base =
      this.configService.get<string>('MINIO_PUBLIC_ENDPOINT') ?? '';

    if (base) {
      const normalized = base.replace(/\/$/, '');
      return `${normalized}/${objectName}`;
    }

    return this.getPresignedUrl(objectName, 60 * 60 * 24);
  }

  async deleteObject(
    objectName: string,
    bucket: string = this.bucket,
  ): Promise<void> {
    this.logger.debug(`Delete object from MinIO: ${bucket}/${objectName}`);
    await this.minio.removeObject(bucket, objectName);
  }
}
