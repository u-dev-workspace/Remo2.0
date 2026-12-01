import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';

/**
 * DTO написаны на class-validator, потому что глобальный ValidationPipe
 * проверяет только его. Прежние zod-схемы (createZodDto) не валидировались
 * вовсе: ZodValidationPipe в проекте не подключён.
 */

/** Роли, доступные при самостоятельной регистрации. ADMIN и BUSINESS сюда не входят. */
export const SELF_REGISTER_ROLES = ['CLIENT', 'CONTRACTOR'] as const;
export type SelfRegisterRole = (typeof SELF_REGISTER_ROLES)[number];

export class RegisterDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;

  // 6 символов: столько требует мобильное приложение (веб требует 8).
  @ApiProperty({ minLength: 6 })
  @IsString()
  @MinLength(6)
  password: string;

  @ApiPropertyOptional({ enum: SELF_REGISTER_ROLES, default: 'CLIENT' })
  @IsOptional()
  @IsIn(SELF_REGISTER_ROLES)
  role?: SelfRegisterRole;

  @ApiProperty({ minLength: 2 })
  @IsString()
  @MinLength(2)
  name: string;

  @ApiPropertyOptional({ description: 'ID города' })
  @IsOptional()
  @IsString()
  cityId?: string;

  @ApiPropertyOptional({ description: 'Прежнее имя поля cityId', deprecated: true })
  @IsOptional()
  @IsString()
  city?: string;
}

export class LoginDto {
  // Формат и длину здесь не ограничиваем: учётки, созданные до появления
  // валидации, должны продолжать входить.
  @ApiProperty({ example: 'user@example.com' })
  @IsString()
  @IsNotEmpty()
  email: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  password: string;
}

export class ValidateTokenDto {
  @ApiProperty()
  @IsString()
  @MinLength(10)
  accessToken: string;
}

export class RefreshTokenDto {
  @ApiProperty()
  @IsString()
  @MinLength(10)
  refreshToken: string;
}

export class NameDto {
  // Необязательное: фронты шлют сюда и { cityId } без имени, такой запрос
  // должен проходить без изменений, как и раньше.
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;
}
