import {
  cleanFilename,
  dateOnlyToDb,
  daysBetween,
  dbToDateOnly,
  isDateOnly,
  isWorkOverdue,
  progressOf,
  resolveTimeZone,
  roundDownTo,
  sniffImage,
  stageOverdueDays,
  todayInTimeZone,
  workStateFromAssignment,
} from './works.util';

describe('works.util: даты без времени', () => {
  it.each(['2026-12-01', '2028-02-29', '2000-01-31'])('принимает дату %s', (value) => {
    expect(isDateOnly(value)).toBe(true);
  });

  it.each([
    '2026-02-30', // такого дня нет
    '2027-02-29', // не високосный год
    '2026-13-01',
    '2026-1-5',
    '01.12.2026',
    '2026-12-01T00:00:00.000Z',
    '',
    null,
    undefined,
    20261201,
    new Date(),
  ])('отклоняет %p', (value) => {
    expect(isDateOnly(value)).toBe(false);
  });

  it('пишет и читает день без сдвига', () => {
    const stored = dateOnlyToDb('2026-12-01');
    expect(stored.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(dbToDateOnly(stored)).toBe('2026-12-01');
  });

  it('пустое значение столбца читается как null', () => {
    expect(dbToDateOnly(null)).toBeNull();
    expect(dbToDateOnly(undefined)).toBeNull();
  });

  it('считает дни между датами, в том числе через границу месяца и года', () => {
    expect(daysBetween('2026-12-01', '2026-12-01')).toBe(0);
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
    expect(daysBetween('2026-12-05', '2026-12-01')).toBe(-4);
  });
});

describe('works.util: «сегодня» в часовом поясе', () => {
  // Алматы живёт по UTC+5: новые сутки там начинаются в 19:00 UTC
  it('до 19:00 UTC в Алматы ещё тот же день', () => {
    expect(todayInTimeZone('Asia/Almaty', new Date('2026-12-01T18:59:59Z'))).toBe('2026-12-01');
  });

  it('с 19:00 UTC в Алматы уже следующий день', () => {
    expect(todayInTimeZone('Asia/Almaty', new Date('2026-12-01T19:00:00Z'))).toBe('2026-12-02');
  });

  it('в UTC день меняется в полночь UTC', () => {
    expect(todayInTimeZone('UTC', new Date('2026-12-01T23:59:59Z'))).toBe('2026-12-01');
    expect(todayInTimeZone('UTC', new Date('2026-12-02T00:00:00Z'))).toBe('2026-12-02');
  });

  it('неизвестный или пустой пояс заменяется поясом по умолчанию', () => {
    expect(resolveTimeZone('Asia/Almaty')).toBe('Asia/Almaty');
    expect(resolveTimeZone('Europe/London')).toBe('Europe/London');
    expect(resolveTimeZone('Not/AZone')).toBe('Asia/Almaty');
    expect(resolveTimeZone('')).toBe('Asia/Almaty');
    expect(resolveTimeZone(undefined)).toBe('Asia/Almaty');
  });
});

describe('works.util: состояние ведения', () => {
  it.each([
    ['ACCEPTED', 'ACTIVE'],
    ['COMPLETED', 'COMPLETED'],
    ['RELEASED', 'TERMINATED'],
    // эти статусы у назначения с ведением не ожидаются, но менять ведение в них нельзя
    ['PENDING', 'TERMINATED'],
    ['DECLINED', 'TERMINATED'],
    ['CANCELLED', 'TERMINATED'],
    ['SOMETHING_NEW', 'TERMINATED'],
  ])('назначение %s → ведение %s', (status, state) => {
    expect(workStateFromAssignment(status)).toBe(state);
  });
});

describe('works.util: просрочка и прогресс', () => {
  const today = '2026-12-10';

  it('этап просрочен, если плановая дата окончания прошла, а он не закрыт', () => {
    expect(stageOverdueDays({ status: 'IN_PROGRESS', plannedEndAt: '2026-12-07' }, today)).toBe(3);
    expect(stageOverdueDays({ status: 'PLANNED', plannedEndAt: '2026-12-09' }, today)).toBe(1);
  });

  it('в день окончания этап ещё не просрочен', () => {
    expect(stageOverdueDays({ status: 'IN_PROGRESS', plannedEndAt: today }, today)).toBe(0);
  });

  it('закрытый этап и этап без плановой даты не просрочены', () => {
    expect(stageOverdueDays({ status: 'DONE', plannedEndAt: '2026-11-01' }, today)).toBe(0);
    expect(stageOverdueDays({ status: 'PLANNED', plannedEndAt: null }, today)).toBe(0);
  });

  it('прогресс — доля закрытых этапов', () => {
    expect(progressOf([])).toEqual({ stagesTotal: 0, stagesDone: 0, percent: 0 });
    expect(
      progressOf([{ status: 'DONE' }, { status: 'IN_PROGRESS' }, { status: 'PLANNED' }]),
    ).toEqual({ stagesTotal: 3, stagesDone: 1, percent: 33 });
    expect(progressOf([{ status: 'DONE' }, { status: 'DONE' }]).percent).toBe(100);
  });

  const base = {
    state: 'ACTIVE' as const,
    plannedEndAt: null,
    today,
    overdueStagesCount: 0,
    stagesTotal: 2,
    stagesDone: 0,
  };

  it('ведение просрочено, если просрочен хотя бы один этап', () => {
    expect(isWorkOverdue({ ...base, overdueStagesCount: 1 })).toBe(true);
  });

  it('ведение просрочено, если общий срок прошёл, а этапы закрыты не все', () => {
    expect(isWorkOverdue({ ...base, plannedEndAt: '2026-12-09' })).toBe(true);
    expect(isWorkOverdue({ ...base, plannedEndAt: '2026-12-09', stagesTotal: 0 })).toBe(true);
  });

  it('ведение не просрочено, если срок не прошёл или все этапы закрыты', () => {
    expect(isWorkOverdue(base)).toBe(false);
    expect(isWorkOverdue({ ...base, plannedEndAt: today })).toBe(false);
    expect(isWorkOverdue({ ...base, plannedEndAt: '2026-12-09', stagesDone: 2 })).toBe(false);
  });

  it.each(['COMPLETED', 'TERMINATED'] as const)(
    'для ведения в состоянии %s просрочка не считается',
    (state) => {
      expect(
        isWorkOverdue({ ...base, state, plannedEndAt: '2026-11-01', overdueStagesCount: 2 }),
      ).toBe(false);
    },
  );
});

describe('works.util: файлы', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const webp = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from('WEBPVP8 '),
  ]);

  it('определяет JPEG, PNG и WebP по первым байтам', () => {
    expect(sniffImage(jpeg)).toEqual({ mime: 'image/jpeg', ext: 'jpg' });
    expect(sniffImage(png)).toEqual({ mime: 'image/png', ext: 'png' });
    expect(sniffImage(webp)).toEqual({ mime: 'image/webp', ext: 'webp' });
  });

  it.each([
    ['пустой файл', Buffer.alloc(0)],
    ['HTML', Buffer.from('<html><script>alert(1)</script></html>')],
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['PDF', Buffer.from('%PDF-1.7')],
    ['GIF', Buffer.from('GIF89a')],
    ['RIFF, но не WebP', Buffer.from('RIFF\u0000\u0000\u0000\u0000WAVEfmt ')],
  ])('не принимает %s', (_name, buffer) => {
    expect(sniffImage(buffer)).toBeNull();
  });

  it('оставляет от имени файла только само имя', () => {
    expect(cleanFilename('C:\\Users\\me\\кухня.jpg', 'photo.jpg')).toBe('кухня.jpg');
    expect(cleanFilename('../../etc/passwd', 'photo.jpg')).toBe('passwd');
    expect(cleanFilename('a\u0000b\n.png', 'photo.jpg')).toBe('ab.png');
  });

  it('пустое имя заменяется запасным, длинное обрезается', () => {
    expect(cleanFilename(undefined, 'photo.jpg')).toBe('photo.jpg');
    expect(cleanFilename('   ', 'photo.jpg')).toBe('photo.jpg');
    expect(cleanFilename('x'.repeat(500), 'photo.jpg')).toHaveLength(180);
  });

  it('округляет момент подписи вниз до шага', () => {
    const step = 30 * 60 * 1000;
    expect(roundDownTo(new Date('2026-12-01T10:47:13.500Z'), step).toISOString()).toBe(
      '2026-12-01T10:30:00.000Z',
    );
    expect(roundDownTo(new Date('2026-12-01T10:30:00.000Z'), step).toISOString()).toBe(
      '2026-12-01T10:30:00.000Z',
    );
  });
});
