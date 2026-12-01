import {
    Injectable,
    ConflictException,
    UnauthorizedException,
    InternalServerErrorException,
    NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MetricsService } from '../common/metrics/metrics.service';
import * as argon2 from 'argon2';
import { JwtService } from '@nestjs/jwt';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaCodes } from '../common/prisma-codes';

type RegisterInput = {
    email: string; password: string;
    role?: string; name: string;
    cityId?: string;
    /** прежнее имя поля cityId */
    city?: string;
};

@Injectable()
export class AuthService {
    constructor(
        private prisma: PrismaService,
        private jwt: JwtService,
        private metrics: MetricsService,
    ) {}

    async register(data: RegisterInput) {
        // Самостоятельно можно стать только клиентом или исполнителем.
        // Роль не берём из запроса как есть: иначе можно зарегистрироваться как ADMIN.
        const role: UserRole =
            data.role === UserRole.CONTRACTOR ? UserRole.CONTRACTOR : UserRole.CLIENT;

        try {
            const hash = await argon2.hash(data.password);
            const cityId = await this.resolveCityId(data.cityId ?? data.city);

            // Всё выполняем в одной транзакции, чтобы не было "битых" пользователей
            const result = await this.prisma.$transaction(async (tx) => {
                const user = await tx.user.create({
                    data: {
                        email: data.email,
                        passwordHash: hash,
                        role,
                        name: data.name,
                        cityId,
                    },
                });

                // Если это исполнитель — создаём профиль Contractor
                if (role === UserRole.CONTRACTOR) {
                    await tx.contractor.create({
                        data: {
                            userId: user.id,
                            // companyName и about можно не указывать, если в схеме nullable
                        },
                    });
                }

                return user;
            });

            this.metrics.authAttemptsTotal.inc({ result: 'register_success' });
            return this.issueTokens(result.id, result.role);
        } catch (e: any) {
            this.metrics.authAttemptsTotal.inc({ result: 'register_failure' });
            if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === PrismaCodes.UNIQUE_VIOLATION) {
                throw new ConflictException('Email already in use');
            }
            console.error('REGISTER_ERROR', e);
            throw new InternalServerErrorException('REGISTER_FAILED');
        }
    }


    /** Возвращает id города, только если такой город существует. Иначе null. */
    private async resolveCityId(cityId?: string | null): Promise<string | null> {
        if (!cityId) return null;
        const city = await this.prisma.city.findUnique({
            where: { id: cityId },
            select: { id: true },
        });
        return city?.id ?? null;
    }

    async login(email: string, password: string) {
        const user = await this.prisma.user.findUnique({ where: { email } });
        if (!user || !user.passwordHash || !(await argon2.verify(user.passwordHash, password))) {
            this.metrics.authAttemptsTotal.inc({ result: 'login_failure' });
            throw new UnauthorizedException('AUTH_INVALID_CREDENTIALS');
        }
        this.metrics.authAttemptsTotal.inc({ result: 'login_success' });
        return this.issueTokens(user.id, user.role);
    }

    async getPublicById(id: string) {
        const user = await this.prisma.user.findUnique({
            where: { id },
            include: {
                contractor: true,
                projects: true,           // при желании сузить поля — поменяй на select
                Conversation: true,
                Subscription: true,
                City:true,
            },
        });
        if (!user) throw new NotFoundException('User not found');

        // выкидываем пароль
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { passwordHash, ...safe } = user as any;
        return safe;
    }

    async setName(id: string, name?: string) {
        const user = await this.prisma.user.update({
            where: { id },
            data:{
                name: name,
            }
        });
        if (!user) throw new NotFoundException('User not found');

        // выкидываем пароль
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { passwordHash, ...safe } = user as any;
        return safe;
    }

    async getUnAuthConractorRec(){
        return this.prisma.contractor.findMany({
            take: 4,
            include: {
                city: { select: { nameRu: true, nameKk: true, nameEn: true, } },
                user: { select: { avatarUrl: true, name: true } }

            },
        });
    }

    async getUnAuthProjectRec(){
        // публичная подборка для главной: только проекты, открытые для откликов
        return await this.prisma.project.findMany({
            where: { status: { in: ['OPEN', 'IN_TALK'] } },
            orderBy: { createdAt: 'desc' },
            take: 4,
        })
    }
    // private async issueTokens(userId: string, role: string) {
    //     const access = await this.jwt.signAsync({ sub: userId, role }, { expiresIn: '24h' });
    //     const refresh = await this.jwt.signAsync({ sub: userId, role, typ: 'refresh' }, { expiresIn: '30d' });
    //     return { accessToken: access, refreshToken: refresh };
    // }

    // ======= базовый профиль пользователя для ответов микросервиса =======
    async getUserProfile(userId: string) {
        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            select: {
                id: true,
                email: true,
                role: true,
                name: true,
                City: true,
            },
        });

        if (!user) {
            throw new NotFoundException('User not found');
        }

        return user;
    }

    // ======= проверка access-токена =======
    async validateAccessToken(accessToken: string) {
        try {
            const payload = await this.jwt.verifyAsync(accessToken); // секрет уже задан в JwtModule
            const user = await this.getUserProfile(payload.sub);

            return {
                isAuthenticated: true,
                user,
            };
        } catch (e) {
            // здесь без проброса исключения — микросервису удобнее иметь флаг
            return {
                isAuthenticated: false,
                user: null,
            };
        }
    }

    // ======= рефреш токена =======
    async refreshTokens(refreshToken: string) {
        let payload: any;
        try {
            payload = await this.jwt.verifyAsync(refreshToken);
        } catch {
            throw new UnauthorizedException('Invalid refresh token');
        }

        // защита от использования access-токена как refresh
        if (payload.typ !== 'refresh') {
            throw new UnauthorizedException('Invalid token type');
        }

        const user = await this.getUserProfile(payload.sub);

        const tokens = await this.issueTokens(user.id, user.role);

        return {
            isAuthenticated: true,
            user,
            ...tokens, // { accessToken, refreshToken }
        };
    }

    // ======= уже был у тебя =======
    private async issueTokens(userId: string, role: string) {
        const access = await this.jwt.signAsync(
          { sub: userId, role },
          { expiresIn: '24h' },
        );
        const refresh = await this.jwt.signAsync(
          { sub: userId, role, typ: 'refresh' },
          { expiresIn: '30d' },
        );
        return { accessToken: access, refreshToken: refresh };
    }
}
