import { Prisma } from '@prisma/client';

/**
 * Поля пользователя, которые можно отдавать другим пользователям.
 * Никогда не используйте `include: { user: true }` в ответах API:
 * так наружу уходят passwordHash, email и телефон.
 */
export const PUBLIC_USER_SELECT = {
  id: true,
  name: true,
  avatarUrl: true,
} satisfies Prisma.UserSelect;

/** Поля пользователя, видимые коллегам по компании. */
export const COMPANY_MEMBER_USER_SELECT = {
  id: true,
  name: true,
  email: true,
  avatarUrl: true,
  role: true,
} satisfies Prisma.UserSelect;
