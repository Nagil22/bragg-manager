/** Why a file should not be recommended for deletion. */
export type FileRisk =
  | 'app-bundle' | 'system' | 'build-cache' | 'in-use'
  | 'app-data'   // app settings/libraries, hidden config files
  | 'project'    // inside a code project — moving one file breaks it
  | 'cloud';     // online-only placeholder; takes no local space

export interface FileMeta {
  id: string;
  name: string;
  path: string;
  size: number;
  mtime: number;       // modified time ms
  atime: number;       // accessed time ms
  birthtime: number;   // created time ms
  extension: string;
  type: FileType;
  risk?: FileRisk;     // undefined = safe to delete
  hash?: string;       // SHA-256 of contents, set only when another file has identical contents
  duplicateOf?: { path: string; size: number; mtime: number }; // the copy that will be kept
}

/** Outcome of a delete/move. `doneIds` lists exactly the files that were handled. */
export interface ActionResult {
  success: boolean;
  message: string;
  doneIds: string[];
  doneBytes: number;       // space cleared from the source disk (0 for a move within one disk)
  failed: Array<{ file: string; error: string }>;
  cancelled?: boolean;     // user closed the folder picker
  limitReached?: boolean;  // free allowance used up
}

export type FileType = 'video' | 'photo' | 'audio' | 'document' | 'archive' | 'diskimage' | 'temp' | 'other';

export interface Recommendation {
  id: string;
  type: 'move' | 'delete' | 'keep';
  title: string;
  description: string;
  action: string;
  size: string;        // formatted
  sizeBytes: number;
  priority: 'high' | 'medium' | 'low';
  icon: string;
  source: 'rule' | 'ai';
  files: FileMeta[];
  suggestedFolder?: string;
  aiEnhanced?: boolean;
  aiReason?: string;
}

export interface StorageAction {
  type: 'move' | 'delete';
  files: FileMeta[];
  destination?: string; // external path
}

export interface DriveInfo {
  name: string;
  mountPoint: string;
  capacity: number;
  free: number;
  isRemovable: boolean;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ScanContext {
  dirPath: string;
  totalFiles: number;
  totalSizeBytes: number;
  timestamp: number;
  recommendations: Array<{
    title: string;
    description: string;
    type: string;
    sizeBytes: number;
    fileCount: number;
  }>;
  riskCounts: {
    appBundle: number;
    system: number;
    buildCache: number;
    inUse: number;
    other: number;
  };
  topFiles: Array<{
    name: string;
    path: string;
    size: number;
    type: string;
    ageDays: number;
    risk?: string;
  }>;
}