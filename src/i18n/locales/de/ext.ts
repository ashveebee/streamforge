import type { Messages } from '../en';

const ext: Messages['ext'] = {
  tokens: {
    calTitle: 'Kalender',
    calSubtitle: 'Abonniere ihn in deiner Kalender-App, um zu sehen, wann Angefragtes erscheint.',
    calAll: 'Alles, was Sonarr und Radarr erwarten',
    calMine: 'Nur meine Anfragen',
    calMake: 'Kalenderadresse erstellen',
    calHint: 'Füge diese Adresse in Google Kalender (Weitere Kalender → Per URL), Apple Kalender (Ablage → Neues Kalenderabonnement) oder Outlook (Kalender hinzufügen → Aus dem Internet abonnieren) ein. Wer sie hat, sieht diesen Kalender – behalte sie für dich.',
    apiTitle: 'API-Tokens',
    apiSubtitle: 'Für Skripte und Hausautomation. Sende ihn als „Authorization: Bearer …“; er handelt in deinem Namen.',
    name: 'Name',
    readOnly: 'Nur lesen',
    canChange: 'Darf ändern',
    make: 'Token erstellen',
    shownOnce: 'Jetzt kopieren: Er wird nicht noch einmal angezeigt.',
    copy: 'Kopieren',
    copied: 'Kopiert',
    none: 'Noch keine.',
    lastUsed: 'Zuletzt benutzt {when}',
    neverUsed: 'Nie benutzt',
    remove: '{name} entfernen',
    confirmRemove: '„{name}“ entfernen? Alles, was es nutzt, funktioniert dann nicht mehr.',
    kind: {
      api: 'API',
      calendar: 'Kalender',
    },
    adminTitle: 'Persönliche Tokens',
    adminSubtitle: 'API-Tokens und Kalenderadressen, die Personen erstellt haben. Hier kannst du jeden widerrufen.',
    revoke: '{name} widerrufen',
  },
};

export default ext;
