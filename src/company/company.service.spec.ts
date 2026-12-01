import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { CompanyService } from './company.service';
import { PrismaService } from '../prisma/prisma.service';
import { COMPANY_MEMBER_USER_SELECT } from '../common/selects';

const mockPrisma = {
  company: { findUnique: jest.fn() },
  user: { findUnique: jest.fn(), create: jest.fn() },
  companyEmployee: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
};

const head = { id: 'u_head', role: 'CLIENT' };
const manager = { id: 'u_manager', role: 'BUSINESS' };
const employee = { id: 'u_employee', role: 'BUSINESS' };
const outsider = { id: 'u_outsider', role: 'CLIENT' };
const platformAdmin = { id: 'u_admin', role: 'ADMIN' };

const companyRoles: Record<string, string> = {
  u_head: 'HEAD',
  u_manager: 'MANAGEMENT',
  u_employee: 'EMPLOYEE',
};

describe('CompanyService: доступ к сотрудникам', () => {
  let service: CompanyService;

  beforeEach(async () => {
    jest.resetAllMocks();
    mockPrisma.company.findUnique.mockResolvedValue({ id: 'co1' });

    // findUnique по паре (companyId, userId) — членство вызывающего;
    // findUnique по id — сотрудник, над которым выполняется действие.
    mockPrisma.companyEmployee.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.companyId_userId) {
        const role = companyRoles[where.companyId_userId.userId];
        return role ? { role, isActive: true } : null;
      }
      return targets[where.id] ?? null;
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [CompanyService, { provide: PrismaService, useValue: mockPrisma }],
    }).compile();
    service = module.get(CompanyService);
  });

  const targets: Record<string, any> = {
    e_head: { id: 'e_head', companyId: 'co1', role: 'HEAD' },
    e_manager: { id: 'e_manager', companyId: 'co1', role: 'MANAGEMENT' },
    e_employee: { id: 'e_employee', companyId: 'co1', role: 'EMPLOYEE' },
  };

  describe('список сотрудников', () => {
    it('доступен сотруднику компании и не содержит хеш пароля', async () => {
      mockPrisma.companyEmployee.findMany.mockResolvedValue([]);
      await service.listCompanyEmployees('co1', employee);

      const args = mockPrisma.companyEmployee.findMany.mock.calls[0][0];
      expect(args.include.user).toEqual({ select: COMPANY_MEMBER_USER_SELECT });
      expect(COMPANY_MEMBER_USER_SELECT).not.toHaveProperty('passwordHash');
    });

    it('недоступен постороннему', async () => {
      await expect(service.listCompanyEmployees('co1', outsider)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.companyEmployee.findMany).not.toHaveBeenCalled();
    });

    it('доступен администратору платформы', async () => {
      mockPrisma.companyEmployee.findMany.mockResolvedValue([]);
      await expect(service.listCompanyEmployees('co1', platformAdmin)).resolves.toEqual([]);
    });
  });

  describe('добавление сотрудника', () => {
    const dto = { email: 'new@example.com' } as any;

    it.each([
      ['посторонний', outsider],
      ['рядовой сотрудник', employee],
    ])('%s добавить не может', async (_who, actor) => {
      await expect(service.addEmployeeToCompany('co1', dto, actor)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
      expect(mockPrisma.companyEmployee.create).not.toHaveBeenCalled();
    });

    it('руководитель добавляет рядового сотрудника', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u_new' });
      mockPrisma.companyEmployee.findUnique.mockImplementation(async ({ where }: any) =>
        where.companyId_userId?.userId === manager.id ? { role: 'MANAGEMENT', isActive: true } : null,
      );
      mockPrisma.companyEmployee.create.mockResolvedValue({ id: 'e_new' });

      const result = await service.addEmployeeToCompany('co1', dto, manager);

      expect(result.password).toBeNull();
      expect(mockPrisma.companyEmployee.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ role: 'EMPLOYEE' }) }),
      );
    });

    it('руководитель не может назначить другого руководителя', async () => {
      await expect(
        service.addEmployeeToCompany('co1', { ...dto, role: 'MANAGEMENT' }, manager),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('роль HEAD не назначается никому', async () => {
      await expect(
        service.addEmployeeToCompany('co1', { ...dto, role: 'HEAD' }, head),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('удаление и смена роли', () => {
    it('посторонний не может удалить сотрудника', async () => {
      await expect(service.removeEmployee('e_employee', outsider)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.companyEmployee.delete).not.toHaveBeenCalled();
    });

    it('руководитель удаляет рядового, но не другого руководителя', async () => {
      await service.removeEmployee('e_employee', manager);
      expect(mockPrisma.companyEmployee.delete).toHaveBeenCalledWith({ where: { id: 'e_employee' } });

      await expect(service.removeEmployee('e_manager', manager)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('владельца удалить нельзя', async () => {
      await expect(service.removeEmployee('e_head', head)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('менять роли может только владелец', async () => {
      await expect(
        service.updateEmployeeRole('e_employee', { role: 'MANAGEMENT' } as any, manager),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await service.updateEmployeeRole('e_employee', { role: 'MANAGEMENT' } as any, head);
      expect(mockPrisma.companyEmployee.update).toHaveBeenCalledWith({
        where: { id: 'e_employee' },
        data: { role: 'MANAGEMENT' },
      });
    });
  });
});
