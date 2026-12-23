// Every area of the app has its own file. A new area goes in en/ first, then here and in each language.
import type { Messages } from '../en';
import core from './core';
import acct from './acct';
import admin from './admin';
import cfg from './cfg';
import ext from './ext';
import feat from './feat';
import kometa from './kometa';
import library from './library';
import media from './media';
import more from './more';
import req from './req';
import sec from './sec';
import svc from './svc';
import ui from './ui';
import watch from './watch';
import widgets from './widgets';

const ptBR: Messages = { ...core, acct, admin, cfg, ext, feat, kometa, library, media, more, req, sec, svc, ui, watch, widgets };

export default ptBR;
