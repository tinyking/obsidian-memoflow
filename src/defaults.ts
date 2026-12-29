import type { LocationItem, LocationType, MemoflowSettings } from './types';

export const DEFAULT_SETTINGS: MemoflowSettings = {
  editorPlaceholder: '此刻有什么想法？支持 #标签、[[双链]]、- [ ] 待办…',
  saveButtonLabel: '记录',
  defaultPrefix: '- ',
  timeFormat: 'HH:mm',
  defaultLocation: 'DAILY',
  locations: [
    { value: 'DAILY', enabled: true, target: '', insert: 'bottom' },
    { value: 'JOURNAL', enabled: true, target: '', insert: 'bottom' },
    { value: 'FILE', enabled: true, target: 'MemoFlow/inbox.md', insert: 'bottom' },
    { value: 'MULTI', enabled: true, target: 'MemoFlow/Thino', insert: 'bottom', fileFormat: 'YYYY-MM-DD' },
    { value: 'CANVAS', enabled: true, target: 'MemoFlow/board.canvas', insert: 'bottom' },
  ],
  dailyFolder: '10 Journal',
  dailyFormat: 'YYYY-MM-DD',
  dailyTemplate: '',
  journalGranularity: 'day',
  journal: {
    week: { folder: '10 Journal/Weekly', format: 'gggg-[W]ww', template: '' },
    month: { folder: '10 Journal/Monthly', format: 'YYYY-MM', template: '' },
    year: { folder: '10 Journal/Yearly', format: 'YYYY', template: '' },
  },
  multiFolder: 'MemoFlow/Thino',
  singleFilePath: 'MemoFlow/inbox.md',
  canvasPath: 'MemoFlow/board.canvas',
  autoTagEnabled: false,
  autoTags: '',
  insertTimeFormat: 'HH:mm',

  scanDailyFolderOnly: true,
  extraScanFolders: '',
  scanAllVault: false,

  defaultView: 'list',
  defaultTheme: 'default',
  showTime: true,
  showSourceLink: true,
  showTagColors: true,
  compactMode: false,
  memoDailyTarget: 5,
  heatmapColor: '#d97757',
  momentIconText: '随想',
  footerSignature: '语霖 · 执笔为语，心落成霖',
  shareAuthorName: '',
  shareAvatarPath: '',
  shareQrEnabled: true,
  shareQrImagePath: '',
  shareQrCaption: '扫码关注公众号',

  reviewCount: 8,
  reviewExcludeDoneTasks: true,

  enableHttpApi: false,
  httpApiIpType: '127.0.0.1',
  httpApiPort: 43998,
  httpApiToken: '',

  openOnStartup: false,
  autoOpenCenterLeaf: false,

  archiveTag: 'archived',
  pinTag: 'pin',
};

export function getEnabledLocations(settings: MemoflowSettings): LocationItem[] {
  const list = (settings.locations || []).filter((l) => l.enabled);
  return list.length > 0 ? list : [{ value: 'DAILY', enabled: true, target: '', insert: 'bottom' }];
}

export function isValidLocationType(v: string): v is LocationType {
  return ['DAILY', 'JOURNAL', 'FILE', 'MULTI', 'CANVAS'].includes(v);
}
