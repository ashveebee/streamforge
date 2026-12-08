import type { Messages } from '../en';

const ext: Messages['ext'] = {
  tokens: {
    calTitle: 'Calendário',
    calSubtitle: 'Assine no seu app de calendário para ver quando sai o que você pediu.',
    calAll: 'Tudo o que o Sonarr e o Radarr esperam',
    calMine: 'Só o que eu pedi',
    calMake: 'Criar um endereço de calendário',
    calHint: 'Cole este endereço no Google Agenda (Outras agendas → Do URL), no Calendário da Apple (Arquivo → Nova assinatura) ou no Outlook (Adicionar calendário → Assinar da Web). Quem tiver o endereço vê este calendário, então não compartilhe.',
    apiTitle: 'Tokens de API',
    apiSubtitle: 'Para scripts e automação residencial. Envie como “Authorization: Bearer …”; ele age em seu nome.',
    name: 'Nome',
    readOnly: 'Somente leitura',
    canChange: 'Pode fazer alterações',
    make: 'Criar token',
    shownOnce: 'Copie agora: ele não será mostrado de novo.',
    copy: 'Copiar',
    copied: 'Copiado',
    none: 'Nenhum ainda.',
    lastUsed: 'Usado pela última vez {when}',
    neverUsed: 'Nunca usado',
    remove: 'Remover {name}',
    confirmRemove: 'Remover “{name}”? O que usa isso para de funcionar.',
    kind: {
      api: 'API',
      calendar: 'Calendário',
    },
    adminTitle: 'Tokens pessoais',
    adminSubtitle: 'Tokens de API e endereços de calendário que as pessoas criaram. Revogue qualquer um aqui.',
    revoke: 'Revogar {name}',
  },
};

export default ext;
