import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateAssignmentDto {
  @ApiProperty({ description: 'ID проекта (заказа)' })
  @IsString()
  @IsNotEmpty()
  projectId: string;

  @ApiProperty({ description: 'ID исполнителя (Contractor.id, не User.id)' })
  @IsString()
  @IsNotEmpty()
  contractorId: string;
}

export class ListAssignmentsQueryDto {
  @ApiProperty({ description: 'ID проекта (заказа)' })
  @IsString()
  @IsNotEmpty()
  projectId: string;
}

export class ReleaseAssignmentDto {
  @ApiPropertyOptional({ description: 'Причина расторжения', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
