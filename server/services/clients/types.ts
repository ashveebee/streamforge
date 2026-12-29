export const CLIENT_TYPES = ['qbittorrent', 'transmission', 'biglybt', 'rtorrent', 'deluge', 'sabnzbd', 'nzbget', 'haul'] as const;
export type ClientType = (typeof CLIENT_TYPES)[number];

export interface ClientConfig {
  id: string;
  type: ClientType;
  name: string;
  url: string;
  username?: string;
  password?: string;
  apiKey?: string;
  /** Accept self-signed or otherwise unverifiable HTTPS certificates. */
  skipTlsVerify?: boolean;
  enabled: boolean;
  createdAt: string;
}

export type ItemState = 'downloading' | 'seeding' | 'paused' | 'queued' | 'checking' | 'stalled' | 'completed' | 'error';

export interface ClientItem {
  id: string;
  name: string;
  state: ItemState;
  /** 0–1. */
  progress: number;
  size: number;
  downloaded: number;
  downSpeed: number;
  upSpeed: number;
  /** Seconds, when known. */
  eta?: number;
  ratio?: number;
  category?: string;
  /** File hosters this download uses (e.g. ddownload, 1fichier, rapidgator). */
  hosters?: string[];
  addedAt?: string;
  error?: string;
}

export interface ClientQuota {
  hoster: string;
  /** Remaining traffic in bytes when the hoster has a finite quota. */
  remainingBytes?: number;
  status: 'ok' | 'limited' | 'error';
  message?: string;
  expiresAt?: string;
}

export interface ClientSnapshot {
  version?: string;
  protocol: 'torrent' | 'usenet' | 'ddl';
  downSpeed: number;
  upSpeed: number;
  /** Bytes/s; 0 or undefined = unlimited. */
  downLimit?: number;
  upLimit?: number;
  paused: boolean;
  freeSpace?: number;
  items: ClientItem[];
  /** Finite hoster quotas and dynamically detected hoster limits (unlimited healthy accounts omitted). */
  quotas?: ClientQuota[];
}

export type ItemAction = 'pause' | 'resume' | 'remove' | 'remove-data';

export interface ClientAdapter {
  version(): Promise<string | undefined>;
  snapshot(): Promise<ClientSnapshot>;
  setPaused(paused: boolean): Promise<void>;
  item(id: string, action: ItemAction): Promise<void>;
  /** Bytes/s, 0 = unlimited. `up` is ignored by usenet and DDL clients. */
  setLimits(down: number, up: number): Promise<void>;
  /** Categories, schedules and seeding limits, where the client supports them. */
  settings?: ClientSettingsApi;
}

/* ------------------------------- settings ------------------------------- */

/** A download category and where its files go. */
export interface ClientCategory {
  name: string;
  savePath: string;
}

export type ScheduleDays = 'every' | 'weekdays' | 'weekends' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** Speed limits in bytes/s (0 = unlimited) and when the alternative limits apply. */
export interface SpeedSettings {
  downLimit: number;
  upLimit: number;
  altDownLimit: number;
  altUpLimit: number;
  schedule: { enabled: boolean; from: string; to: string; days: ScheduleDays };
}

/** When a finished torrent stops seeding. */
export interface SeedingSettings {
  ratioEnabled: boolean;
  ratio: number;
  timeEnabled: boolean;
  minutes: number;
  /** qBittorrent: what happens at the limit. Transmission always stops. */
  action?: 'stop' | 'remove' | 'remove-data' | 'superseed';
  /** Transmission counts minutes without activity, qBittorrent minutes seeding. */
  timeMeaning: 'seeding' | 'idle';
}

/** The settings StreamForge can change in a client; each part is optional. */
export interface ClientSettingsApi {
  categories?: {
    list(): Promise<ClientCategory[]>;
    create(c: ClientCategory): Promise<void>;
    update(c: ClientCategory): Promise<void>;
    remove(name: string): Promise<void>;
  };
  speed?: { get(): Promise<SpeedSettings>; set(s: SpeedSettings): Promise<void> };
  seeding?: { get(): Promise<SeedingSettings>; set(s: SeedingSettings): Promise<void> };
}
