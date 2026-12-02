import { toPublicObjectKey } from './public-object-key';

describe('toPublicObjectKey', () => {
  it.each([
    ['projects/u1/photo.jpg', 'projects/u1/photo.jpg'],
    ['chats/c1/1700_abc_план этажа.pdf', 'chats/c1/1700_abc_план этажа.pdf'],
    ['reviews/1731-uuid.png', 'reviews/1731-uuid.png'],
    // ведущие слэши убираются: MinIO читает такой ключ как обычный
    ['/projects/u1/photo.jpg', 'projects/u1/photo.jpg'],
    ['//projects/u1/photo.jpg', 'projects/u1/photo.jpg'],
    // знак процента допустим: в старых ключах встречаются имена файлов пользователей
    ['projects/u1/100%25.png', 'projects/u1/100%25.png'],
    // слово works не в начале ключа — обычный публичный файл
    ['projects/works/photo.jpg', 'projects/works/photo.jpg'],
    ['workshop/photo.jpg', 'workshop/photo.jpg'],
  ])('пропускает публичный ключ %j', (raw, expected) => {
    expect(toPublicObjectKey(raw)).toBe(expected);
  });

  it.each([
    'works/w1/1700-uuid.jpg',
    'works',
    'works/',
    // варианты обхода: параметр маршрута приходит уже раскодированным,
    // поэтому `%2Fworks/x`, `works%2Fx` и `%77orks/x` выглядят так же
    '/works/w1/a.jpg',
    '//works/w1/a.jpg',
    'Works/w1/a.jpg',
    'WORKS/w1/a.jpg',
    'works./w1/a.jpg',
    'works /w1/a.jpg',
  ])('закрывает приватный префикс: %j', (raw) => {
    expect(toPublicObjectKey(raw)).toBeNull();
  });

  it.each([
    './works/w1/a.jpg',
    'projects/../works/w1/a.jpg',
    '../works/w1/a.jpg',
    'projects//works/a.jpg',
    'projects/u1/',
    'projects/./a.jpg',
    'works\\w1\\a.jpg',
    'projects/u1/a\u0000.jpg',
    'projects/u1/a\n.jpg',
  ])('отклоняет ключ с подозрительным путём: %j', (raw) => {
    expect(toPublicObjectKey(raw)).toBeNull();
  });

  it.each([undefined, null, '', '/', '///', 42, {}, ['works/a.jpg']])(
    'отклоняет пустое или нестроковое значение: %j',
    (raw) => {
      expect(toPublicObjectKey(raw)).toBeNull();
    },
  );

  it('отклоняет слишком длинный ключ', () => {
    expect(toPublicObjectKey('projects/' + 'a'.repeat(1024))).toBeNull();
  });
});
