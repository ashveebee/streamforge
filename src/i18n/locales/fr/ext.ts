import type { Messages } from '../en';

const ext: Messages['ext'] = {
  tokens: {
    calTitle: 'Calendrier',
    calSubtitle: 'Abonne-toi dans ton application d’agenda pour voir quand sort ce que tu as demandé.',
    calAll: 'Tout ce qu’attendent Sonarr et Radarr',
    calMine: 'Seulement mes demandes',
    calMake: 'Créer une adresse d’agenda',
    calHint: 'Colle cette adresse dans Google Agenda (Autres agendas → À partir de l’URL), Calendrier d’Apple (Fichier → Nouvel abonnement) ou Outlook (Ajouter un calendrier → S’abonner à partir du web). Toute personne qui l’a peut voir cet agenda : garde-la pour toi.',
    apiTitle: 'Jetons d’API',
    apiSubtitle: 'Pour les scripts et la domotique. Envoie-le en « Authorization: Bearer … » ; il agit en ton nom.',
    name: 'Nom',
    readOnly: 'Lecture seule',
    canChange: 'Peut modifier',
    make: 'Créer le jeton',
    shownOnce: 'Copie-le maintenant : il ne sera plus affiché.',
    copy: 'Copier',
    copied: 'Copié',
    none: 'Aucun pour l’instant.',
    lastUsed: 'Utilisé {when}',
    neverUsed: 'Jamais utilisé',
    remove: 'Supprimer {name}',
    confirmRemove: 'Supprimer « {name} » ? Tout ce qui l’utilise cessera de fonctionner.',
    kind: {
      api: 'API',
      calendar: 'Agenda',
    },
    adminTitle: 'Jetons personnels',
    adminSubtitle: 'Jetons d’API et adresses d’agenda créés par chacun. Révoque-les ici.',
    revoke: 'Révoquer {name}',
  },
};

export default ext;
