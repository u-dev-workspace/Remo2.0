import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateCompanyDto,
  AddCompanyEmployeeDto,
  UpdateCompanyEmployeeRoleDto,
  UpdateCompanyEmployeePositionDto,
} from './dto/create-company.dto';
import { CompanyRole, UserRole } from '@prisma/client';
import { randomBytes } from 'crypto';
import * as argon2 from 'argon2';
import { COMPANY_MEMBER_USER_SELECT } from '../common/selects';

/** Пользователь из JWT: то, что кладёт JwtStrategy.validate в req.user. */
export type CompanyActor = { id: string; role?: UserRole | string };

const MANAGERS: CompanyRole[] = [CompanyRole.HEAD, CompanyRole.MANAGEMENT];

@Injectable()
export class CompanyService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Проверяет, что пользователь — активный сотрудник компании
   * (и, если задано, имеет одну из ролей). ADMIN платформы проходит всегда.
   * Возвращает роль пользователя в компании или null для ADMIN не из компании.
   */
  private async requireMembership(
    companyId: string,
    actor: CompanyActor,
    allowed?: CompanyRole[],
  ): Promise<CompanyRole | null> {
    if (!actor?.id) throw new ForbiddenException('Нет идентификатора пользователя в токене');

    const membership = await this.prisma.companyEmployee.findUnique({
      where: { companyId_userId: { companyId, userId: actor.id } },
      select: { role: true, isActive: true },
    });
    const active = membership?.isActive ? membership : null;

    if (actor.role === UserRole.ADMIN) return active?.role ?? null;

    if (!active) throw new ForbiddenException('Нет доступа к этой компании');
    if (allowed && !allowed.includes(active.role)) {
      throw new ForbiddenException('Недостаточно прав в компании');
    }
    return active.role;
  }

  /**
   * Создание компании:
   *  - создаём Company (manager = creatorUserId)
   *  - создаём CompanyEmployee с ролью HEAD для создателя
   */
  async createCompany(dto: CreateCompanyDto, creatorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      // 1. создаём компанию и указываем manager (userId)
      const company = await tx.company.create({
        data: {
          name: dto.name,
          description: dto.description ?? null,
          purpose: dto.purpose,
          userId: creatorUserId,
        },
      });

      // 2. создатель становится HEAD-сотрудником компании
      await tx.companyEmployee.create({
        data: {
          companyId: company.id,
          userId: creatorUserId,
          role: CompanyRole.HEAD,
          isActive: true,
        },
      });

      return company;
    });
  }

  // ==================== СОТРУДНИКИ ====================

  /**
   * Добавить сотрудника в компанию по email. Доступно HEAD и MANAGEMENT.
   * Назначить роль выше EMPLOYEE может только HEAD; роль HEAD не назначается.
   *
   * Если User с таким email не существует, создаём его со сгенерированным
   * паролем. Пароль возвращается один раз в ответе: другого канала доставки
   * (email, SMS) в проекте пока нет.
   */
  async addEmployeeToCompany(
    companyId: string,
    dto: AddCompanyEmployeeDto,
    actor: CompanyActor,
  ) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Компания не найдена');
    }

    const actorRole = await this.requireMembership(companyId, actor, MANAGERS);

    const newRole = dto.role ?? CompanyRole.EMPLOYEE;
    if (newRole === CompanyRole.HEAD) {
      throw new BadRequestException('Роль HEAD есть только у владельца компании');
    }
    const isPlatformAdmin = actor.role === UserRole.ADMIN;
    if (newRole !== CompanyRole.EMPLOYEE && actorRole !== CompanyRole.HEAD && !isPlatformAdmin) {
      throw new ForbiddenException('Назначать руководителей может только владелец компании');
    }

    // 1. ищем пользователя по email
    let user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: COMPANY_MEMBER_USER_SELECT,
    });

    let generatedPassword: string | null = null;

    // 2. если пользователя нет — создаём нового
    if (!user) {
      generatedPassword = randomBytes(6).toString('hex'); // 12 символов hex
      const passwordHash = await argon2.hash(generatedPassword);

      const nameFromEmail = dto.email.split('@')[0];

      user = await this.prisma.user.create({
        data: {
          email: dto.email,
          name: dto.name || nameFromEmail,
          passwordHash,
          role: UserRole.BUSINESS, // сотрудник компании — бизнес-пользователь
        },
        select: COMPANY_MEMBER_USER_SELECT,
      });
    }

    // 3. проверяем, не добавлен ли уже в эту компанию
    const existingEmployee = await this.prisma.companyEmployee.findUnique({
      where: {
        companyId_userId: {
          companyId,
          userId: user.id,
        },
      },
    });

    if (existingEmployee) {
      throw new BadRequestException(
        'Этот пользователь уже является сотрудником компании',
      );
    }

    // 4. создаём CompanyEmployee
    const employee = await this.prisma.companyEmployee.create({
      data: {
        companyId,
        userId: user.id,
        role: newRole,
        position: dto.position ?? null,
        isActive: true,
      },
      include: {
        user: { select: COMPANY_MEMBER_USER_SELECT },
      },
    });

    return {
      employee,
      user,
      password: generatedPassword, // null, если юзер уже существовал
    };
  }

  /**
   * Удаление сотрудника. Доступно HEAD и MANAGEMENT своей компании.
   * HEAD удалить нельзя; MANAGEMENT может удалять только EMPLOYEE.
   */
  async removeEmployee(employeeId: string, actor: CompanyActor) {
    const employee = await this.prisma.companyEmployee.findUnique({
      where: { id: employeeId },
    });

    if (!employee) {
      throw new NotFoundException('Сотрудник не найден');
    }

    const actorRole = await this.requireMembership(employee.companyId, actor, MANAGERS);

    if (employee.role === CompanyRole.HEAD) {
      throw new BadRequestException(
        'Нельзя удалить владельца (HEAD) компании',
      );
    }

    if (actorRole === CompanyRole.MANAGEMENT && employee.role !== CompanyRole.EMPLOYEE) {
      throw new ForbiddenException('Удалять руководителей может только владелец компании');
    }

    return this.prisma.companyEmployee.delete({
      where: { id: employeeId },
    });
  }

  /**
   * Обновление роли сотрудника (MANAGEMENT / EMPLOYEE). Доступно только HEAD.
   * Роль владельца не меняется, и роль HEAD через этот метод не назначается.
   */
  async updateEmployeeRole(
    employeeId: string,
    dto: UpdateCompanyEmployeeRoleDto,
    actor: CompanyActor,
  ) {
    const employee = await this.prisma.companyEmployee.findUnique({
      where: { id: employeeId },
    });

    if (!employee) {
      throw new NotFoundException('Сотрудник не найден');
    }

    await this.requireMembership(employee.companyId, actor, [CompanyRole.HEAD]);

    if (employee.role === CompanyRole.HEAD) {
      throw new BadRequestException('Нельзя изменить роль владельца (HEAD) компании');
    }
    if (dto.role === CompanyRole.HEAD) {
      throw new BadRequestException('Роль HEAD есть только у владельца компании');
    }

    return this.prisma.companyEmployee.update({
      where: { id: employeeId },
      data: {
        role: dto.role,
      },
    });
  }

  /**
   * Обновление должности сотрудника (position). Доступно HEAD и MANAGEMENT.
   */
  async updateEmployeePosition(
    employeeId: string,
    dto: UpdateCompanyEmployeePositionDto,
    actor: CompanyActor,
  ) {
    const employee = await this.prisma.companyEmployee.findUnique({
      where: { id: employeeId },
    });

    if (!employee) {
      throw new NotFoundException('Сотрудник не найден');
    }

    await this.requireMembership(employee.companyId, actor, MANAGERS);

    return this.prisma.companyEmployee.update({
      where: { id: employeeId },
      data: {
        position: dto.position,
      },
    });
  }

  /**
   * Сотрудники компании. Доступно любому активному сотруднику этой компании.
   */
  async listCompanyEmployees(companyId: string, actor: CompanyActor) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Компания не найдена');
    }

    await this.requireMembership(companyId, actor);

    return this.prisma.companyEmployee.findMany({
      where: { companyId },
      include: {
        user: { select: COMPANY_MEMBER_USER_SELECT },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }
}
