import type { FeedbackCategory, Locale, NotificationCategory, RetainedItem } from '@ufe/shared';

/** Ends a sentence with one period, even when it already ends in an abbreviation such as "p. m.". */
export function sentence(text: string): string {
  return text.endsWith('.') ? text : `${text}.`;
}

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
  /** A person's feedback, to the team's inbox. */
  feedbackReceived: {
    subject: (category: string) => string;
    intro: string;
    categories: Record<FeedbackCategory, string>;
    from: (email: string) => string;
    category: (category: string) => string;
    page: (path: string) => string;
    noPage: string;
    language: (locale: string) => string;
    sent: (when: string) => string;
    contact: string;
    noContact: string;
  };
  /** US-074: the trial's one reminder. */
  trialEnding: {
    subject: (plan: string, space: string) => string;
    body: (plan: string, space: string, when: string) => string;
    after: string;
    button: string;
    plans: { personal: string; hogar: string; negocio: string };
  };
  /** US-068: the deletion, asked for and then done. */
  deletionScheduled: {
    subject: string;
    body: (when: string) => string;
    cancel: string;
    button: string;
    notYou: string;
  };
  accountDeleted: {
    subject: string;
    body: (when: string) => string;
    retainedIntro: (years: number) => string;
    retained: Record<RetainedItem, string>;
    goodbye: string;
  };
  /** US-027: what is coming due, so it can be paid before it is late. */
  obligationsDue: {
    subject: (count: number, space: string) => string;
    intro: (space: string) => string;
    when: { soon: (date: string) => string; today: string; late: (date: string) => string };
    total: (amount: string) => string;
    button: string;
    why: string;
    stop: string;
  };
  documentsExpiring: {
    subject: (count: number, space: string) => string;
    intro: (space: string) => string;
    when: { soon: (date: string) => string; today: string; late: (date: string) => string };
    on: (target: string) => string;
    button: string;
    why: string;
    stop: string;
  };
  digest: {
    subject: (count: number) => string;
    intro: (week: string) => string;
    categories: Record<NotificationCategory, (n: number) => string>;
    yours: string;
    button: string;
    why: string;
    stop: string;
  };
  invitation: {
    subject: (space: string) => string;
    body: (inviter: string, kind: string, space: string, role: string) => string;
    kinds: { household: string; business: string };
    roles: { administrator: string; contributor: string; viewer: string; professional: string };
    nothingYet: string;
    button: string;
    expires: (when: string) => string;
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
      expires: (when) => sentence(`Este enlace vence el ${when}`),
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
      expires: (when) => sentence(`El enlace sirve una sola vez y vence el ${when}`),
      ignore: 'Si no lo pediste, ignora este mensaje. Tu contraseña no cambia.',
    },
    feedbackReceived: {
      subject: (category) => `Comentario en UFE: ${category}`,
      intro: 'Alguien te escribió desde UFE:',
      categories: { problem: 'Un problema', idea: 'Una idea', question: 'Una pregunta', praise: 'Algo que le gusta' },
      from: (email) => `De: ${email}`,
      category: (category) => `Tipo: ${category}`,
      page: (path) => `Estaba en: ${path}`,
      noPage: 'Página: no indicada',
      language: (locale) => `Idioma: ${locale}`,
      sent: (when) => `Enviado: ${when}`,
      contact: 'Acepta que le escribas: responde a este correo y le llega a esa persona.',
      noContact: 'Pidió que no le escribas sobre esto.',
    },
    passwordChanged: {
      subject: 'Tu contraseña de UFE cambió',
      body: (when) => `${sentence(`La contraseña de tu cuenta cambió el ${when}`)} Cerramos la sesión en todos tus dispositivos.`,
      notYou: 'Si no fuiste tú, restablécela ahora mismo.',
      button: 'Restablecer mi contraseña',
    },
    trialEnding: {
      subject: (plan, space) => `Tu prueba de ${plan} en ${space} termina pronto`,
      body: (plan, space, when) => `${sentence(`La prueba de ${plan} en ${space} termina el ${when}`)} No necesitas hacer nada.`,
      after: 'Después sigues en Gratis: todo lo que registraste queda ahí y lo puedes ver y exportar. Lo que es del plan ya no se podrá agregar hasta que lo actives.',
      button: 'Ver los planes',
      plans: { personal: 'Personal', hogar: 'Hogar', negocio: 'Negocio' },
    },
    deletionScheduled: {
      subject: 'Pediste eliminar tu cuenta de UFE',
      body: (when) => `${sentence(`Tu cuenta y tus espacios se eliminarán el ${when}`)} Hasta entonces todo sigue igual y puedes descargar tus datos.`,
      cancel: 'Si cambias de idea, cancela la eliminación antes de esa fecha.',
      button: 'Ver o cancelar la eliminación',
      notYou: 'Si no fuiste tú, cancélala y cambia tu contraseña.',
    },
    accountDeleted: {
      subject: 'Tu cuenta de UFE fue eliminada',
      body: (when) => `${sentence(`Eliminamos tu cuenta y tus espacios el ${when}`)} Ya no puedes entrar con este correo.`,
      retainedIntro: (years) => `Esto se conserva durante el plazo legal de ${years} años y después se elimina:`,
      retained: {
        audit_trail: 'El historial de cambios de tus espacios: quién cambió qué y cuándo, solo con referencias, sin cifras ni nombres.',
        deletion_record: 'Un registro de que pediste y completamos la eliminación, con sus fechas.',
        others_spaces: 'Lo que registraste en espacios de otras personas sigue en sus libros, atribuido a un ex miembro, sin tu correo.',
      },
      goodbye: 'Gracias por haber usado UFE.',
    },
    obligationsDue: {
      subject: (count, space) => (count === 1 ? `Tienes 1 pago por hacer en ${space}` : `Tienes ${count} pagos por hacer en ${space}`),
      intro: (space) => `Esto vence pronto o ya se pasó de fecha en ${space}:`,
      when: { soon: (date) => `vence el ${date}`, today: 'vence hoy', late: (date) => `se pasó el ${date}` },
      total: (amount) => `En total: ${amount}.`,
      button: 'Ver mis compromisos',
      why: 'Te escribimos porque tienes activados los avisos de pagos en UFE.',
      stop: 'Elige qué avisos recibes, por espacio, en tus ajustes:',
    },
    documentsExpiring: {
      subject: (count, space) => (count === 1 ? `1 documento vence pronto en ${space}` : `${count} documentos vencen pronto en ${space}`),
      intro: (space) => `Estos documentos vencen pronto o ya vencieron en ${space}:`,
      when: { soon: (date) => `vence el ${date}`, today: 'vence hoy', late: (date) => `venció el ${date}` },
      on: (target) => `de «${target}»`,
      button: 'Ver mis documentos',
      why: 'Te escribimos porque tienes activados los avisos en UFE.',
      stop: 'Elige qué avisos recibes, por espacio, en tus ajustes:',
    },
    digest: {
      subject: (count) => (count === 1 ? 'Tu resumen semanal: 1 aviso' : `Tu resumen semanal: ${count} avisos`),
      intro: (week) => `Lo que guardamos para tu resumen desde antes del ${week}:`,
      categories: {
        due: (n) => (n === 1 ? '1 pago por vencer' : `${n} pagos por vencer`),
        documents: (n) => (n === 1 ? '1 documento por vencer' : `${n} documentos por vencer`),
        plan: (n) => (n === 1 ? '1 aviso de tu plan' : `${n} avisos de tu plan`),
        members: (n) => (n === 1 ? '1 persona nueva' : `${n} personas nuevas`),
        rules: (n) => (n === 1 ? '1 aviso sobre un error en tus cálculos' : `${n} avisos sobre errores en tus cálculos`),
      },
      yours: 'Tuyo',
      button: 'Ver mis avisos',
      why: 'Te escribimos porque elegiste recibir estos avisos en un resumen semanal.',
      stop: 'Elige qué avisos recibes, por espacio, en tus ajustes:',
    },
    invitation: {
      subject: (space) => `Te invitaron a ${space} en UFE`,
      body: (inviter, kind, space, role) => `${inviter} te invitó a unirte ${kind} «${space}» en UFE como ${role}.`,
      // Contracted with the preposition: "unirte al hogar", never "a el hogar".
      kinds: { household: 'al hogar', business: 'al negocio' },
      roles: { administrator: 'administrador/a', contributor: 'colaborador/a', viewer: 'lector/a', professional: 'profesional' },
      nothingYet: 'No tendrás acceso a nada hasta que aceptes la invitación.',
      button: 'Ver la invitación',
      expires: (when) => sentence(`La invitación vence el ${when}`),
      ignore: 'Si no conoces a esta persona, ignora este mensaje. No se hará nada.',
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
      expires: (when) => sentence(`This link expires on ${when}`),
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
      expires: (when) => sentence(`The link works once and expires on ${when}`),
      ignore: 'If you did not ask for this, ignore this message. Your password stays the same.',
    },
    feedbackReceived: {
      subject: (category) => `UFE feedback: ${category}`,
      intro: 'Someone wrote to you from UFE:',
      categories: { problem: 'A problem', idea: 'An idea', question: 'A question', praise: 'Something they like' },
      from: (email) => `From: ${email}`,
      category: (category) => `Type: ${category}`,
      page: (path) => `They were on: ${path}`,
      noPage: 'Page: not given',
      language: (locale) => `Language: ${locale}`,
      sent: (when) => `Sent: ${when}`,
      contact: 'They agreed to be contacted: reply to this email and it reaches them.',
      noContact: 'They asked not to be contacted about this.',
    },
    passwordChanged: {
      subject: 'Your UFE password changed',
      body: (when) => `${sentence(`Your account password changed on ${when}`)} We signed you out on every device.`,
      notYou: 'If this was not you, reset it right away.',
      button: 'Reset my password',
    },
    trialEnding: {
      subject: (plan, space) => `Your ${plan} trial in ${space} ends soon`,
      body: (plan, space, when) => `${sentence(`The ${plan} trial in ${space} ends on ${when}`)} You do not need to do anything.`,
      after: 'Afterwards you are on Gratis: everything you recorded stays, and you can see and export it. What belongs to the plan can no longer be added until you activate it.',
      button: 'See the plans',
      plans: { personal: 'Personal', hogar: 'Hogar', negocio: 'Negocio' },
    },
    deletionScheduled: {
      subject: 'You asked to delete your UFE account',
      body: (when) => `${sentence(`Your account and your spaces will be deleted on ${when}`)} Until then nothing changes, and you can download your data.`,
      cancel: 'If you change your mind, cancel the deletion before that date.',
      button: 'See or cancel the deletion',
      notYou: 'If this was not you, cancel it and change your password.',
    },
    accountDeleted: {
      subject: 'Your UFE account was deleted',
      body: (when) => `${sentence(`We deleted your account and your spaces on ${when}`)} You can no longer sign in with this email.`,
      retainedIntro: (years) => `This is kept for the legal period of ${years} years, then deleted:`,
      retained: {
        audit_trail: 'The change history of your spaces: who changed what and when, as references only, with no figures or names.',
        deletion_record: 'A record that you asked for the deletion and that we carried it out, with the dates.',
        others_spaces: "What you recorded in other people's spaces stays in their books, attributed to a former member, without your email.",
      },
      goodbye: 'Thank you for using UFE.',
    },
    obligationsDue: {
      subject: (count, space) => (count === 1 ? `You have 1 payment to make in ${space}` : `You have ${count} payments to make in ${space}`),
      intro: (space) => `Coming due soon or already past its date in ${space}:`,
      when: { soon: (date) => `due ${date}`, today: 'due today', late: (date) => `past due since ${date}` },
      total: (amount) => `In all: ${amount}.`,
      button: 'See my commitments',
      why: 'You are getting this because payment reminders are on in UFE.',
      stop: 'Choose which notices you get, per space, in your settings:',
    },
    documentsExpiring: {
      subject: (count, space) => (count === 1 ? `1 document expires soon in ${space}` : `${count} documents expire soon in ${space}`),
      intro: (space) => `These documents expire soon or have expired in ${space}:`,
      when: { soon: (date) => `expires ${date}`, today: 'expires today', late: (date) => `expired ${date}` },
      on: (target) => `for "${target}"`,
      button: 'See my documents',
      why: 'You are getting this because reminders are on in UFE.',
      stop: 'Choose which notices you get, per space, in your settings:',
    },
    digest: {
      subject: (count) => (count === 1 ? 'Your weekly digest: 1 notice' : `Your weekly digest: ${count} notices`),
      intro: (week) => `What we held for your digest from before ${week}:`,
      categories: {
        due: (n) => (n === 1 ? '1 payment coming due' : `${n} payments coming due`),
        documents: (n) => (n === 1 ? '1 document expiring' : `${n} documents expiring`),
        plan: (n) => (n === 1 ? '1 notice about your plan' : `${n} notices about your plan`),
        members: (n) => (n === 1 ? '1 new person' : `${n} new people`),
        rules: (n) => (n === 1 ? '1 notice about an error in your calculations' : `${n} notices about errors in your calculations`),
      },
      yours: 'Yours',
      button: 'See my notices',
      why: 'You are getting this because you chose a weekly digest for these notices.',
      stop: 'Choose which notices you get, per space, in your settings:',
    },
    invitation: {
      subject: (space) => `You are invited to ${space} on UFE`,
      body: (inviter, kind, space, role) => `${inviter} invited you to join ${kind} "${space}" on UFE as ${role}.`,
      kinds: { household: 'the household', business: 'the business' },
      roles: { administrator: 'an administrator', contributor: 'a contributor', viewer: 'a viewer', professional: 'a professional' },
      nothingYet: 'You will not have access to anything until you accept the invitation.',
      button: 'See the invitation',
      expires: (when) => sentence(`The invitation expires on ${when}`),
      ignore: 'If you do not know this person, ignore this message. Nothing will happen.',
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
      expires: (when) => sentence(`Ce lien expire le ${when}`),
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
      expires: (when) => sentence(`Le lien ne fonctionne qu'une fois et expire le ${when}`),
      ignore: "Si vous ne l'avez pas demandé, ignorez ce message. Votre mot de passe ne change pas.",
    },
    feedbackReceived: {
      subject: (category) => `Avis sur UFE : ${category}`,
      intro: 'Quelqu’un vous a écrit depuis UFE :',
      categories: { problem: 'Un problème', idea: 'Une idée', question: 'Une question', praise: 'Quelque chose qui lui plaît' },
      from: (email) => `De : ${email}`,
      category: (category) => `Type : ${category}`,
      page: (path) => `Page consultée : ${path}`,
      noPage: 'Page : non indiquée',
      language: (locale) => `Langue : ${locale}`,
      sent: (when) => `Envoyé : ${when}`,
      contact: 'Accepte d’être contacté : répondez à cet e-mail et il lui parviendra.',
      noContact: 'A demandé à ne pas être contacté à ce sujet.',
    },
    passwordChanged: {
      subject: 'Votre mot de passe UFE a changé',
      body: (when) => `${sentence(`Le mot de passe de votre compte a changé le ${when}`)} Nous vous avons déconnecté de tous vos appareils.`,
      notYou: "Si ce n'était pas vous, réinitialisez-le immédiatement.",
      button: 'Réinitialiser mon mot de passe',
    },
    trialEnding: {
      subject: (plan, space) => `Votre essai ${plan} dans ${space} se termine bientôt`,
      body: (plan, space, when) => `${sentence(`L'essai ${plan} dans ${space} se termine le ${when}`)} Vous n'avez rien à faire.`,
      after: "Ensuite vous êtes sur Gratis : tout ce que vous avez enregistré reste, et vous pouvez le consulter et l'exporter. Ce qui relève du plan ne pourra plus être ajouté tant que vous ne l'activez pas.",
      button: 'Voir les plans',
      plans: { personal: 'Personal', hogar: 'Hogar', negocio: 'Negocio' },
    },
    deletionScheduled: {
      subject: 'Vous avez demandé la suppression de votre compte UFE',
      body: (when) => `${sentence(`Votre compte et vos espaces seront supprimés le ${when}`)} D'ici là rien ne change, et vous pouvez télécharger vos données.`,
      cancel: "Si vous changez d'avis, annulez la suppression avant cette date.",
      button: 'Voir ou annuler la suppression',
      notYou: "Si ce n'était pas vous, annulez-la et changez votre mot de passe.",
    },
    accountDeleted: {
      subject: 'Votre compte UFE a été supprimé',
      body: (when) => `${sentence(`Nous avons supprimé votre compte et vos espaces le ${when}`)} Vous ne pouvez plus vous connecter avec cette adresse.`,
      retainedIntro: (years) => `Ceci est conservé pendant la durée légale de ${years} ans, puis supprimé :`,
      retained: {
        audit_trail: "L'historique des modifications de vos espaces : qui a modifié quoi et quand, sous forme de références seulement, sans montants ni noms.",
        deletion_record: 'Une trace de votre demande de suppression et de son exécution, avec les dates.',
        others_spaces: "Ce que vous avez enregistré dans les espaces d'autres personnes reste dans leurs livres, attribué à un ancien membre, sans votre adresse.",
      },
      goodbye: "Merci d'avoir utilisé UFE.",
    },
    obligationsDue: {
      subject: (count, space) => (count === 1 ? `1 paiement à faire dans ${space}` : `${count} paiements à faire dans ${space}`),
      intro: (space) => `Bientôt dû ou déjà en retard dans ${space} :`,
      when: { soon: (date) => `échéance le ${date}`, today: 'échéance aujourd’hui', late: (date) => `en retard depuis le ${date}` },
      total: (amount) => `Au total : ${amount}.`,
      button: 'Voir mes engagements',
      why: 'Vous recevez ce message car les rappels de paiement sont activés dans UFE.',
      stop: 'Choisissez vos avis, par espace, dans vos réglages :',
    },
    documentsExpiring: {
      subject: (count, space) => (count === 1 ? `1 document expire bientôt dans ${space}` : `${count} documents expirent bientôt dans ${space}`),
      intro: (space) => `Ces documents expirent bientôt ou ont expiré dans ${space} :`,
      when: { soon: (date) => `expire le ${date}`, today: 'expire aujourd’hui', late: (date) => `a expiré le ${date}` },
      on: (target) => `pour « ${target} »`,
      button: 'Voir mes documents',
      why: 'Vous recevez ce message car les rappels sont activés dans UFE.',
      stop: 'Choisissez vos avis, par espace, dans vos réglages :',
    },
    digest: {
      subject: (count) => (count === 1 ? 'Votre résumé hebdomadaire : 1 avis' : `Votre résumé hebdomadaire : ${count} avis`),
      intro: (week) => `Ce que nous avons gardé pour votre résumé, d’avant le ${week} :`,
      categories: {
        due: (n) => (n === 1 ? '1 paiement à échéance' : `${n} paiements à échéance`),
        documents: (n) => (n === 1 ? '1 document qui expire' : `${n} documents qui expirent`),
        plan: (n) => (n === 1 ? '1 avis sur votre formule' : `${n} avis sur votre formule`),
        members: (n) => (n === 1 ? '1 nouvelle personne' : `${n} nouvelles personnes`),
        rules: (n) => (n === 1 ? '1 avis sur une erreur dans vos calculs' : `${n} avis sur des erreurs dans vos calculs`),
      },
      yours: 'À vous',
      button: 'Voir mes avis',
      why: 'Vous recevez ce message car vous avez choisi un résumé hebdomadaire pour ces avis.',
      stop: 'Choisissez vos avis, par espace, dans vos réglages :',
    },
    invitation: {
      subject: (space) => `Vous êtes invité à ${space} sur UFE`,
      body: (inviter, kind, space, role) => `${inviter} vous a invité à rejoindre ${kind} « ${space} » sur UFE en tant que ${role}.`,
      kinds: { household: 'le foyer', business: "l'entreprise" },
      roles: { administrator: 'administrateur·rice', contributor: 'contributeur·rice', viewer: 'lecteur·rice', professional: 'professionnel·le' },
      nothingYet: "Vous n'aurez accès à rien tant que vous n'aurez pas accepté l'invitation.",
      button: "Voir l'invitation",
      expires: (when) => sentence(`L'invitation expire le ${when}`),
      ignore: "Si vous ne connaissez pas cette personne, ignorez ce message. Rien ne se passera.",
    },
    signature: "L'équipe UFE",
  },
};
