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
  passwordReset: {
    subject: string;
    body: string;
    button: string;
    expires: (when: string) => string;
    ignore: string;
  };
  passwordChanged: {
    subject: string;
    body: (when: string) => string;
    notYou: string;
    button: string;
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
    passwordReset: {
      subject: 'Restablece tu contraseña de UFE',
      body: 'Pediste una contraseña nueva para tu cuenta de UFE. Usa este enlace para elegirla.',
      button: 'Elegir una contraseña nueva',
      expires: (when) => `El enlace sirve una sola vez y vence el ${when}.`,
      ignore: 'Si no lo pediste, ignora este mensaje. Tu contraseña no cambia.',
    },
    passwordChanged: {
      subject: 'Tu contraseña de UFE cambió',
      body: (when) => `La contraseña de tu cuenta cambió el ${when}. Cerramos la sesión en todos tus dispositivos.`,
      notYou: 'Si no fuiste tú, restablécela ahora mismo.',
      button: 'Restablecer mi contraseña',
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
    passwordReset: {
      subject: 'Reset your UFE password',
      body: 'You asked for a new password for your UFE account. Use this link to choose it.',
      button: 'Choose a new password',
      expires: (when) => `The link works once and expires on ${when}.`,
      ignore: 'If you did not ask for this, ignore this message. Your password stays the same.',
    },
    passwordChanged: {
      subject: 'Your UFE password changed',
      body: (when) => `Your account password changed on ${when}. We signed you out on every device.`,
      notYou: 'If this was not you, reset it right away.',
      button: 'Reset my password',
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
    passwordReset: {
      subject: 'Réinitialisez votre mot de passe UFE',
      body: 'Vous avez demandé un nouveau mot de passe pour votre compte UFE. Utilisez ce lien pour le choisir.',
      button: 'Choisir un nouveau mot de passe',
      expires: (when) => `Le lien ne fonctionne qu'une fois et expire le ${when}.`,
      ignore: "Si vous ne l'avez pas demandé, ignorez ce message. Votre mot de passe ne change pas.",
    },
    passwordChanged: {
      subject: 'Votre mot de passe UFE a changé',
      body: (when) => `Le mot de passe de votre compte a changé le ${when}. Nous vous avons déconnecté de tous vos appareils.`,
      notYou: "Si ce n'était pas vous, réinitialisez-le immédiatement.",
      button: 'Réinitialiser mon mot de passe',
    },
    signature: "L'équipe UFE",
  },
};
