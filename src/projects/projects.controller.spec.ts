import { Test, TestingModule } from '@nestjs/testing';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { PrismaService } from '../prisma/prisma.service';
import { JwtGuard } from '../common/guards/jwt.guard';
import { ProjectOwnerGuard } from '../common/guards/project-owner.guard';

const mockProjectsService = {
  create: jest.fn(),
  findOne: jest.fn(),
  update: jest.fn(),
  remove: jest.fn(),
  list: jest.fn(),
  changeStatus: jest.fn(),
};

function guardsOf(method: keyof ProjectsController): unknown[] {
  return Reflect.getMetadata('__guards__', ProjectsController.prototype[method]) ?? [];
}

describe('ProjectsController', () => {
  let controller: ProjectsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ProjectsController],
      providers: [
        { provide: ProjectsService, useValue: mockProjectsService },
        // нужен ProjectOwnerGuard
        { provide: PrismaService, useValue: { project: { findUnique: jest.fn() } } },
      ],
    }).compile();

    controller = module.get<ProjectsController>(ProjectsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  // Раньше эти маршруты пускали любого вошедшего пользователя к чужому проекту.
  it.each([
    'remove',
    'uploadAttachment',
    'setCover',
    'deleteAttachment',
    'uploadProjectFile',
    'changeStatus',
  ] as const)('%s доступен только владельцу проекта', (method) => {
    expect(guardsOf(method)).toEqual([JwtGuard, ProjectOwnerGuard]);
  });

  it('чтение проекта и вложений остаётся публичным', () => {
    expect(guardsOf('getOne')).toEqual([]);
    expect(guardsOf('listAttachments')).toEqual([]);
    expect(guardsOf('listProjectFiles')).toEqual([]);
  });
});
