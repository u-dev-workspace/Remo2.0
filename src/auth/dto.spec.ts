import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  RegisterDto,
  LoginDto,
  RefreshTokenDto,
  ValidateTokenDto,
  NameDto,
} from './dto';

type Ctor<T> = new () => T;

async function errorsFor<T extends object>(cls: Ctor<T>, plain: object) {
  return validate(plainToInstance(cls, plain));
}

function hasError(errors: { property: string }[], property: string) {
  return errors.some((e) => e.property === property);
}

describe('RegisterDto', () => {
  const valid = {
    email: 'user@example.com',
    password: 'strongpass1',
    name: 'Иван',
    cityId: 'city_1',
  };

  it('принимает корректные данные', async () => {
    expect(await errorsFor(RegisterDto, valid)).toHaveLength(0);
  });

  it('role необязателен', async () => {
    expect(hasError(await errorsFor(RegisterDto, valid), 'role')).toBe(false);
  });

  it('принимает role = CLIENT и CONTRACTOR', async () => {
    for (const role of ['CLIENT', 'CONTRACTOR']) {
      expect(await errorsFor(RegisterDto, { ...valid, role })).toHaveLength(0);
    }
  });

  it('отклоняет role = ADMIN', async () => {
    const errors = await errorsFor(RegisterDto, { ...valid, role: 'ADMIN' });
    expect(hasError(errors, 'role')).toBe(true);
  });

  it('отклоняет role = BUSINESS', async () => {
    const errors = await errorsFor(RegisterDto, { ...valid, role: 'BUSINESS' });
    expect(hasError(errors, 'role')).toBe(true);
  });

  it('отклоняет невалидный email', async () => {
    const errors = await errorsFor(RegisterDto, { ...valid, email: 'not-an-email' });
    expect(hasError(errors, 'email')).toBe(true);
  });

  it('отклоняет отсутствующий email', async () => {
    const { email, ...rest } = valid;
    expect(hasError(await errorsFor(RegisterDto, rest), 'email')).toBe(true);
  });

  it('принимает password из 6 символов (минимум мобильного приложения)', async () => {
    const errors = await errorsFor(RegisterDto, { ...valid, password: '123456' });
    expect(hasError(errors, 'password')).toBe(false);
  });

  it('отклоняет password короче 6 символов', async () => {
    const errors = await errorsFor(RegisterDto, { ...valid, password: '12345' });
    expect(hasError(errors, 'password')).toBe(true);
  });

  it('отклоняет name короче 2 символов', async () => {
    const errors = await errorsFor(RegisterDto, { ...valid, name: 'И' });
    expect(hasError(errors, 'name')).toBe(true);
  });

  it('принимает и cityId, и прежнее поле city, и их отсутствие', async () => {
    const { cityId, ...noCity } = valid;
    expect(await errorsFor(RegisterDto, noCity)).toHaveLength(0);
    expect(await errorsFor(RegisterDto, { ...noCity, city: 'city_1' })).toHaveLength(0);
  });

  it('отклоняет cityId не строкой', async () => {
    const errors = await errorsFor(RegisterDto, { ...valid, cityId: 42 });
    expect(hasError(errors, 'cityId')).toBe(true);
  });
});

describe('LoginDto', () => {
  const valid = { email: 'user@example.com', password: 'strongpass1' };

  it('принимает корректные данные', async () => {
    expect(await errorsFor(LoginDto, valid)).toHaveLength(0);
  });

  it('не ограничивает длину пароля (старые учётки должны входить)', async () => {
    expect(await errorsFor(LoginDto, { ...valid, password: '123' })).toHaveLength(0);
  });

  it('отклоняет пустой и отсутствующий password', async () => {
    expect(hasError(await errorsFor(LoginDto, { ...valid, password: '' }), 'password')).toBe(true);
    expect(hasError(await errorsFor(LoginDto, { email: valid.email }), 'password')).toBe(true);
  });

  it('отклоняет отсутствующий email', async () => {
    expect(hasError(await errorsFor(LoginDto, { password: valid.password }), 'email')).toBe(true);
  });
});

describe('RefreshTokenDto', () => {
  it('принимает токен длиннее 10 символов', async () => {
    expect(await errorsFor(RefreshTokenDto, { refreshToken: 'a'.repeat(20) })).toHaveLength(0);
  });

  it('отклоняет токен короче 10 символов', async () => {
    const errors = await errorsFor(RefreshTokenDto, { refreshToken: 'short' });
    expect(hasError(errors, 'refreshToken')).toBe(true);
  });

  it('отклоняет отсутствующий refreshToken', async () => {
    expect(hasError(await errorsFor(RefreshTokenDto, {}), 'refreshToken')).toBe(true);
  });
});

describe('ValidateTokenDto', () => {
  it('принимает токен длиннее 10 символов', async () => {
    expect(await errorsFor(ValidateTokenDto, { accessToken: 'a'.repeat(20) })).toHaveLength(0);
  });

  it('отклоняет токен короче 10 символов', async () => {
    const errors = await errorsFor(ValidateTokenDto, { accessToken: 'short' });
    expect(hasError(errors, 'accessToken')).toBe(true);
  });
});

describe('NameDto', () => {
  it('принимает корректное имя', async () => {
    expect(await errorsFor(NameDto, { name: 'Иван' })).toHaveLength(0);
  });

  it('принимает запрос без name (фронты шлют сюда { cityId })', async () => {
    expect(await errorsFor(NameDto, { cityId: 'city_1' })).toHaveLength(0);
  });

  it('отклоняет name не строкой', async () => {
    expect(hasError(await errorsFor(NameDto, { name: 123 }), 'name')).toBe(true);
  });

  it('отклоняет пустое имя', async () => {
    expect(hasError(await errorsFor(NameDto, { name: '' }), 'name')).toBe(true);
  });
});
