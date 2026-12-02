import { AttachmentRouterController } from './attachment-router.controller';

function reply() {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
}

describe('AttachmentRouterController', () => {
  const service = { serveObject: jest.fn() };
  const controller = new AttachmentRouterController(service as any);

  beforeEach(() => jest.resetAllMocks());

  it('отдаёт публичный файл по нормализованному ключу', async () => {
    const res = reply();
    await controller.serve({ params: { '*': '/projects/u1/a.jpg' } } as any, res);

    expect(service.serveObject).toHaveBeenCalledWith('projects/u1/a.jpg', res);
  });

  it.each(['works/w1/a.jpg', '/works/w1/a.jpg', 'Works/w1/a.jpg', 'projects/../works/w1/a.jpg'])(
    'не отдаёт файлы ведения работ: %j',
    async (key) => {
      const res = reply();
      await controller.serve({ params: { '*': key } } as any, res);

      expect(service.serveObject).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
    },
  );

  it('отвечает 404, если ключа нет', async () => {
    const res = reply();
    await controller.serve({ params: {} } as any, res);

    expect(service.serveObject).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(404);
  });
});
