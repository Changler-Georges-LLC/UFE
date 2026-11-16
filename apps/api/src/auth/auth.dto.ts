import { LOCALES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

// Trimmed before it is checked. Addresses are ASCII, so the service's lowercasing
// and the database's lower() always agree.
const Email = z.string().trim().pipe(z.email().max(254));

const NewPassword = z
  .string()
  .min(10)
  .max(128)
  .refine((p) => p.trim().length > 0, 'Password cannot be only spaces');

export const RegisterSchema = z.object({
  email: Email,
  password: NewPassword,
  locale: z.enum(LOCALES).optional(),
});
export class RegisterDto extends createZodDto(RegisterSchema) {}

export const VerifyEmailSchema = z.object({
  token: z.string().min(20).max(200),
});
export class VerifyEmailDto extends createZodDto(VerifyEmailSchema) {}

/** A new link can be requested with the email, or with the expired token from the old link. */
export const ResendVerificationSchema = z
  .object({
    email: Email.optional(),
    token: z.string().min(20).max(200).optional(),
  })
  .refine((v) => (v.email === undefined) !== (v.token === undefined), 'Send exactly one of email or token');
export class ResendVerificationDto extends createZodDto(ResendVerificationSchema) {}

/** Sign-in checks only the shape; strength rules apply when a password is set, not when it is used. */
export const SignInSchema = z.object({
  email: Email,
  password: z.string().min(1).max(128),
});
export class SignInDto extends createZodDto(SignInSchema) {}

export const ForgotPasswordSchema = z.object({ email: Email });
export class ForgotPasswordDto extends createZodDto(ForgotPasswordSchema) {}

export const ResetPasswordSchema = z.object({
  token: z.string().min(20).max(200),
  password: NewPassword,
});
export class ResetPasswordDto extends createZodDto(ResetPasswordSchema) {}

export const SwitchSpaceSchema = z.object({ spaceId: z.uuid() });
export class SwitchSpaceDto extends createZodDto(SwitchSpaceSchema) {}

/** US-070: changing the password while signed in — the current one first. */
export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: NewPassword,
});
export class ChangePasswordDto extends createZodDto(ChangePasswordSchema) {}
