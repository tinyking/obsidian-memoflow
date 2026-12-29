export type LocationType = 'DAILY' | 'JOURNAL' | 'FILE' | 'MULTI' | 'CANVAS';

export type ViewMode = 'list' | 'chat' | 'grid' | 'waterfall';

export type PageRoute =
  | { page: 'memos' }
  | { page: 'daily-review'; date?: string }
  | { page: 'random-review' }
  | { page: 'stats' }
  | { page: 'archived' }
  | { page: 'trash' };

export interface PeriodConfig {
  folder: string;
  format: string;
  template: string;
}

export interface LocationItem {
  value: LocationType;
  enabled: boolean;
  target: string; // for DAILY/JOURNAL: heading/section name; for FILE: file path; for MULTI: folder path; for CANVAS: canvas path
  insert: 'top' | 'bottom' | 'heading'; // insert position
  fileFormat?: string; // for MULTI filename format
}

export interface MemoflowSettings {
  // Capture
  editorPlaceholder: string;
  saveButtonLabel: string;
  defaultPrefix: string; // e.g. "- "
  timeFormat: string; // e.g. "HH:mm"
  defaultLocation: LocationType;
  locations: LocationItem[];
  dailyFolder: string;
  dailyFormat: string;
  dailyTemplate: string;
  journalGranularity: 'day' | 'week' | 'month' | 'year';
  journal: {
    week: PeriodConfig;
    month: PeriodConfig;
    year: PeriodConfig;
  };
  multiFolder: string;
  singleFilePath: string;
  canvasPath: string;
  autoTagEnabled: boolean;
  autoTags: string; // space separated
  insertTimeFormat: string; // e.g. "HH:mm"

  // Scanning / fetching
  scanDailyFolderOnly: boolean;
  extraScanFolders: string; // newline separated folders to also index
  scanAllVault: boolean;

  // UI
  defaultView: ViewMode;
  defaultTheme: 'default' | 'clean' | 'paper' | 'dark-gold';
  showTime: boolean;
  showSourceLink: boolean;
  showTagColors: boolean;
  compactMode: boolean;
  memoDailyTarget: number; // daily goal
  heatmapColor: string;
  momentIconText: string;
  footerSignature: string;
  shareAuthorName: string;
  shareAvatarPath: string;
  shareQrEnabled: boolean;
  shareQrImagePath: string;
  shareQrCaption: string;

  // Review
  reviewCount: number;
  reviewExcludeDoneTasks: boolean;

  // HTTP API (all free)
  enableHttpApi: boolean;
  httpApiIpType: '127.0.0.1' | '0.0.0.0';
  httpApiPort: number;
  httpApiToken: string;

  // Editor / capture hotkeys behavior
  openOnStartup: boolean;
  autoOpenCenterLeaf: boolean;

  // Thino compatibility (read Thino marker or our own)
  archiveTag: string; // default #archived
  pinTag: string; // default #pin
}

export interface Memo {
  id: string; // stable hash of path + startLine + content
  path: string; // vault file path
  fileName: string;
  startLine: number; // 0-based inclusive line index in source file
  endLine: number; // 0-based inclusive line index
  rawBlock: string; // original lines joined
  content: string; // clean content without leading "- HH:mm" / indent / pin marker
  time: string; // "HH:mm" or ""
  timestamp: number; // epoch ms (from file date + time, or file mtime)
  dateStr: string; // YYYY-MM-DD
  tags: string[]; // without '#'
  links: string[]; // wikilink targets
  task: 'none' | 'todo' | 'done';
  pinned: boolean;
  archived: boolean;
  inTrash: boolean; // file under trash folder / name
}

export interface FilterState {
  text: string;
  tags: string[]; // include tags (AND)
  excludeTags: string[];
  task: 'all' | 'todo' | 'done' | 'with-task';
  pinnedOnly: boolean;
  timeRange: 'all' | 'today' | 'yesterday' | '7d' | '30d' | '90d' | '365d' | 'custom';
  customFrom: string; // YYYY-MM-DD
  customTo: string;
  pathPrefix: string;
  sortBy: 'time-desc' | 'time-asc' | 'created-desc' | 'tag-count';
}
