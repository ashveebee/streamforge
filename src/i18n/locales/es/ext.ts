import type { Messages } from '../en';

const ext: Messages['ext'] = {
  tokens: {
    calTitle: 'Calendario',
    calSubtitle: 'Suscríbete desde tu app de calendario para ver cuándo sale lo que pediste.',
    calAll: 'Todo lo que esperan Sonarr y Radarr',
    calMine: 'Solo lo que pedí',
    calMake: 'Crear una dirección de calendario',
    calHint: 'Pega esta dirección en Google Calendar (Otros calendarios → Desde URL), Calendario de Apple (Archivo → Nueva suscripción) u Outlook (Agregar calendario → Suscribirse desde la web). Quien la tenga puede ver este calendario, así que no la compartas.',
    apiTitle: 'Tokens de API',
    apiSubtitle: 'Para scripts y domótica. Envíalo como «Authorization: Bearer …»; actúa en tu nombre.',
    name: 'Nombre',
    readOnly: 'Solo lectura',
    canChange: 'Puede hacer cambios',
    make: 'Crear token',
    shownOnce: 'Cópialo ahora: no se volverá a mostrar.',
    copy: 'Copiar',
    copied: 'Copiado',
    none: 'Ninguno todavía.',
    lastUsed: 'Usado por última vez {when}',
    neverUsed: 'Nunca usado',
    remove: 'Quitar {name}',
    confirmRemove: '¿Quitar «{name}»? Lo que lo use dejará de funcionar.',
    kind: {
      api: 'API',
      calendar: 'Calendario',
    },
    adminTitle: 'Tokens personales',
    adminSubtitle: 'Tokens de API y direcciones de calendario que ha creado la gente. Revoca cualquiera desde aquí.',
    revoke: 'Revocar {name}',
  },
};

export default ext;
