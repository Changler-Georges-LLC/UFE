import type { Locale } from '@ufe/shared';

/** Email copy. Spanish (es-DO) is written first; English and French follow it. */
export interface EmailMessages {
  intlLocale: string;
  verify: {
    subject: string;
    greeting: string;
    body: string;
    button: string;
    expires: (when: string) => string;
    ignore: string;
  };
  alreadyRegistered: {
    subject: string;
    body: string;
    button: string;
    ignore: string;
  };
  signature: string;
}

export const MESSAGES: Record<Locale, EmailMessages> = {
  es: {
    intlLocale: 'es-DO',
    verify: {
      subject: 'Confirma tu correo en UFE',
      greeting: 'Hola:',
      body: 'Gracias por registrarte en UFE. Confirma tu correo para empezar a usar tu cuenta.',
      button: 'Confirmar mi correo',
      expires: (when) => `Este enlace vence el ${when}.`,
      ignore: 'Si no creaste una cuenta en UFE, ignora este mensaje. No se hará nada.',
    },
    alreadyRegistered: {
      subject: 'Ya tienes una cuenta en UFE',
      body: 'Alguien intentó registrarse con este correo, pero ya tienes una cuenta. Puedes entrar con tu contraseña.',
      button: 'Entrar a UFE',
      ignore: 'Si no fuiste tú, no tienes que hacer nada. Tu cuenta sigue igual.',
    },
    signature: 'El equipo de UFE',
  },
  en: {
    intlLocale: 'en-US',
    verify: {
      subject: 'Confirm your email for UFE',
      greeting: 'Hello,',
      body: 'Thanks for signing up for UFE. Confirm your email to start using your account.',
      button: 'Confirm my email',
      expires: (when) => `This link expires on ${when}.`,
      ignore: 'If you did not create a UFE account, ignore this message. Nothing will happen.',
    },
    alreadyRegistered: {
      subject: 'You already have a UFE account',
      body: 'Someone tried to sign up with this email, but you already have an account. You can sign in with your password.',
      button: 'Sign in to UFE',
      ignore: 'If this was not you, you do not need to do anything. Your account is unchanged.',
    },
    signature: 'The UFE team',
  },
  fr: {
    intlLocale: 'fr-FR',
    verify: {
      subject: 'Confirmez votre adresse e-mail pour UFE',
      greeting: 'Bonjour,',
      body: 'Merci de vous être inscrit sur UFE. Confirmez votre adresse e-mail pour commencer à utiliser votre compte.',
      button: 'Confirmer mon adresse',
      expires: (when) => `Ce lien expire le ${when}.`,
      ignore: "Si vous n'avez pas créé de compte UFE, ignorez ce message. Rien ne se passera.",
    },
    alreadyRegistered: {
      subject: 'Vous avez déjà un compte UFE',
      body: "Quelqu'un a essayé de s'inscrire avec cette adresse, mais vous avez déjà un compte. Vous pouvez vous connecter avec votre mot de passe.",
      button: 'Se connecter à UFE',
      ignore: "Si ce n'était pas vous, vous n'avez rien à faire. Votre compte n'a pas changé.",
    },
    signature: "L'équipe UFE",
  },
};
