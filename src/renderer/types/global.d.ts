import { FileMeta, Recommendation, StorageAction, ActionResult, DriveInfo, ChatMessage, ScanContext } from '../../shared/types';

export interface LicenseState {
  scanCount:          number;
  isPro:              boolean;
  licenseKey?:        string;
  trialExpired:       boolean;
  scanCooldownActive: boolean;
  nextScanAllowedAt?: number;
  resetsAt?:          number;
  aiChatCount:        number;
  moveCount:          number;
  deleteCount:        number;
}

declare global {
  /** Replaced at build time by webpack */
  const process: { env: { NODE_ENV: 'production' | 'development' } };

  interface Window {
    storeSmartAPI: {
      // Scan
      scanDirectory: (dirPath: string) => Promise<{ files: FileMeta[]; recs: Recommendation[] } | null>;
      cancelScan:    () => void;

      // Recommendations
      getRuleRecommendations: (files: FileMeta[]) => Promise<Recommendation[]>;
      enhanceWithAI:          (recs: Recommendation[]) => Promise<Recommendation[]>;

      // Drive
      detectDrive: () => Promise<DriveInfo | null>;
      moveToDrive: (
        files: FileMeta[],
        driveMountPoint: string
      ) => Promise<ActionResult>;
      aiMoveToDrive: (
        recs: Recommendation[],
        driveMountPoint: string
      ) => Promise<ActionResult>;

      // Actions
      executeAction: (action: StorageAction, suggestedFolder?: string) => Promise<ActionResult>;

      // Dialogs + device
      selectDirectory: () => Promise<string | null>;
      getDeviceInfo:   () => Promise<{ hostname: string; totalStorageGB: number; usedStorageGB: number }>;

      // API key
      getApiKey:   () => Promise<string | null>;
      setApiKey:   (key: string) => Promise<void>;
      clearApiKey: () => Promise<void>;

      // Thumbnails
      getThumbnail: (filePath: string) => Promise<string | null>;

      // Scan progress
      onScanProgress:  (handler: (event: any, pct: number) => void) => void;
      offScanProgress: (handler: (event: any, pct: number) => void) => void;

      // Drive move progress
      onDriveMoveProgress:  (handler: (event: any, done: number, total: number) => void) => void;
      offDriveMoveProgress: (handler: (event: any, done: number, total: number) => void) => void;

      // AI auto-arrange progress
      onAIDriveProgress:  (handler: (event: any, done: number, total: number, currentFile: string) => void) => void;
      offAIDriveProgress: (handler: (event: any, done: number, total: number, currentFile: string) => void) => void;

      // OS-level inspection
      checkFilesInUse: (filePaths: string[]) => Promise<string[]>;

      // AI Chat
      chatWithAI: (messages: ChatMessage[], ctx: ScanContext) => Promise<string>;

      // Onboarding
      getOnboarded: () => Promise<boolean>;
      setOnboarded: () => Promise<void>;

      // Shell
      openExternal: (url: string) => Promise<void>;
      showInFolder: (filePath: string) => Promise<void>;

      // Scan cache
      loadScanCache: () => Promise<{ files: FileMeta[]; recs: Recommendation[]; dirPath: string; timestamp: number } | null>;

      // License
      getLicenseState: () => Promise<LicenseState>;
      activateLicense: (key: string) => Promise<{ success: boolean; message: string }>;
      deactivateLicense: () => Promise<{ success: boolean; message: string }>;

      // Developer panel (unpackaged builds only)
      adminResetScans: () => Promise<void>;
      adminSetPro:     (isPro: boolean) => Promise<void>;
    };
  }
}
