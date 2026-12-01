import { ExecutionContext, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ProjectOwnerGuard } from './project-owner.guard';
import { ContractorSelfGuard } from './contractor-self.guard';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY } from '../decorators/roles.decorator';

function httpContext(req: object, handler: object = () => undefined): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => handler,
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

describe('ProjectOwnerGuard', () => {
  const findUnique = jest.fn();
  const guard = new ProjectOwnerGuard({ project: { findUnique } } as any);

  beforeEach(() => findUnique.mockReset());

  it('пропускает владельца проекта', async () => {
    findUnique.mockResolvedValue({ clientId: 'u1' });
    const ctx = httpContext({ user: { id: 'u1', role: 'CLIENT' }, params: { projectId: 'p1' } });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledWith({ where: { id: 'p1' }, select: { clientId: true } });
  });

  it('не пускает другого пользователя', async () => {
    findUnique.mockResolvedValue({ clientId: 'u1' });
    const ctx = httpContext({ user: { id: 'u2', role: 'CLIENT' }, params: { projectId: 'p1' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('пропускает ADMIN', async () => {
    findUnique.mockResolvedValue({ clientId: 'u1' });
    const ctx = httpContext({ user: { id: 'admin', role: 'ADMIN' }, params: { id: 'p1' } });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('отвечает 404, если проекта нет', async () => {
    findUnique.mockResolvedValue(null);
    const ctx = httpContext({ user: { id: 'u1' }, params: { projectId: 'nope' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('не пускает запрос без пользователя и не идёт в базу', async () => {
    const ctx = httpContext({ params: { projectId: 'p1' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    expect(findUnique).not.toHaveBeenCalled();
  });
});

describe('ContractorSelfGuard', () => {
  const findUnique = jest.fn();
  const guard = new ContractorSelfGuard({ contractor: { findUnique } } as any);

  beforeEach(() => findUnique.mockReset());

  it('пропускает самого исполнителя', async () => {
    findUnique.mockResolvedValue({ userId: 'u1' });
    const ctx = httpContext({ user: { id: 'u1' }, params: { contractorId: 'c1' } });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('не пускает другого пользователя', async () => {
    findUnique.mockResolvedValue({ userId: 'u1' });
    const ctx = httpContext({ user: { id: 'u2' }, params: { contractorId: 'c1' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('RolesGuard', () => {
  const reflector = new Reflector();
  const guard = new RolesGuard(reflector);

  function handlerWithRoles(roles?: string[]) {
    const handler = () => undefined;
    if (roles) Reflect.defineMetadata(ROLES_KEY, roles, handler);
    return handler;
  }

  it('пропускает маршрут без @Roles', () => {
    const ctx = httpContext({ user: { id: 'u1', role: 'CLIENT' } }, handlerWithRoles());
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('пропускает подходящую роль', () => {
    const ctx = httpContext({ user: { id: 'a', role: 'ADMIN' } }, handlerWithRoles(['ADMIN']));
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('не пускает другую роль', () => {
    const ctx = httpContext({ user: { id: 'u1', role: 'CLIENT' } }, handlerWithRoles(['ADMIN']));
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('не пускает запрос без пользователя', () => {
    const ctx = httpContext({}, handlerWithRoles(['ADMIN']));
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });
});
