import { useState, useCallback, useEffect, useMemo, useRef, startTransition } from 'react';
import { FileMeta, Recommendation, ScanContext } from '../../shared/types';

type AINote = Pick<Recommendation, 'suggestedFolder' | 'aiReason'>;

export function useStorage() {
  const [files, setFilesState] = useState<FileMeta[]>([]);
  // Always the latest list, so slow background work never brings back files deleted meanwhile
  const filesRef = useRef<FileMeta[]>([]);
  const setFiles = useCallback((next: FileMeta[]) => { filesRef.current = next; setFilesState(next); }, []);
  const [ruleRecs, setRuleRecs] = useState<Recommendation[]>([]);
  // AI output is kept separately and laid over the rule results, so sizes and file lists stay current
  const [aiNotes, setAiNotes] = useState<Map<string, AINote>>(new Map());
  const [skippedIds, setSkippedIds] = useState<Set<string>>(new Set());
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [cacheLoaded, setCacheLoaded] = useState(false);
  const [dirPath, setDirPath] = useState<string | null>(null);
  const [scanTimestamp, setScanTimestamp] = useState<number | null>(null);

  /**
   * Run lsof after a scan/cache-load to mark files currently held open by
   * running processes. Fires async so the UI is already showing results.
   * Refreshes recommendations once in-use info is available.
   */
  const checkInUse = useCallback(async (fileList: FileMeta[]): Promise<void> => {
    try {
      const inUsePaths = await window.storeSmartAPI.checkFilesInUse(fileList.map(f => f.path));
      if (!inUsePaths.length) return;

      const base = filesRef.current;
      const inUseSet = new Set(inUsePaths);
      const updated  = filesRef.current.map(f =>
        inUseSet.has(f.path) && !f.risk ? { ...f, risk: 'in-use' as const } : f
      );
      // Refresh recs with the updated risk labels so in-use files are excluded
      const recs = await window.storeSmartAPI.getRuleRecommendations(updated);
      if (filesRef.current !== base) return checkInUse(filesRef.current); // list changed meanwhile
      setFiles(updated);
      setRuleRecs(recs);
    } catch {
      // lsof unavailable or timed out — not critical, ignore silently
    }
  }, [setFiles]);

  // Restore last scan from disk on mount
  useEffect(() => {
    window.storeSmartAPI.loadScanCache()
      .then(cache => {
        if (cache?.files?.length) {
          setFiles(cache.files);
          startTransition(() => {
            setRuleRecs(cache.recs ?? []);
            if (cache.dirPath) setDirPath(cache.dirPath);
            setScanTimestamp(cache.timestamp ?? Date.now());
          });
          checkInUse(cache.files);
        }
      })
      .catch(() => {})
      .finally(() => setCacheLoaded(true));
  }, [checkInUse]);

  /** Resolves to the new recommendations, or null if cancelled. Throws if the scan fails. */
  const scan = useCallback(async (dirPath: string): Promise<Recommendation[] | null> => {
    setIsScanning(true);
    setScanProgress(0);

    const progressHandler = (_: any, pct: number) => setScanProgress(pct);
    window.storeSmartAPI.onScanProgress(progressHandler);

    try {
      const result = await window.storeSmartAPI.scanDirectory(dirPath);
      if (result === null) return null; // cancelled
      const { files: fileList, recs } = result;
      if (fileList.length === 0) throw new Error('EMPTY');
      setFiles(fileList);
      setRuleRecs(recs);
      setAiNotes(new Map());
      setSkippedIds(new Set());
      setDirPath(dirPath);
      setScanTimestamp(Date.now());
      // Fire lsof check in background — will update files + recs when done
      checkInUse(fileList);
      return recs;
    } finally {
      window.storeSmartAPI.offScanProgress(progressHandler);
      setIsScanning(false);
    }
  }, [checkInUse, setFiles]);

  const enhanceWithAI = useCallback(async (recs: Recommendation[]) => {
    if (!recs.length) return;
    const enhanced = await window.storeSmartAPI.enhanceWithAI(recs);
    setAiNotes(new Map(enhanced.filter(r => r.aiEnhanced)
      .map(r => [r.id, { suggestedFolder: r.suggestedFolder, aiReason: r.aiReason }])));
  }, []);

  /** Remove files from state by ID and re-derive rule recs — no re-scan needed. */
  const removeFiles = useCallback(async (ids: Set<string>) => {
    const updated = filesRef.current.filter(f => !ids.has(f.id));
    setFiles(updated);
    try {
      setRuleRecs(await window.storeSmartAPI.getRuleRecommendations(updated));
    } catch (err) {
      console.error('Failed to refresh recommendations:', err);
    }
  }, [setFiles]);

  /** Remove a recommendation card for the session (files stay on disk). */
  const skipRec = useCallback((id: string) => {
    setSkippedIds(prev => new Set([...prev, id]));
  }, []);

  const displayedRecs = useMemo(
    () => ruleRecs.filter(r => !skippedIds.has(r.id)).map(r => {
      const note = aiNotes.get(r.id);
      return note ? { ...r, ...note, aiEnhanced: true } : r;
    }),
    [aiNotes, ruleRecs, skippedIds]
  );

  /** Builds a compact context object for the AI chat — computed from scan state. */
  const scanContext = useMemo((): ScanContext | null => {
    if (!files.length || !dirPath || !scanTimestamp) return null;

    const totalSizeBytes = files.reduce((s, f) => s + f.size, 0);
    const riskCounts = { appBundle: 0, system: 0, buildCache: 0, inUse: 0, other: 0 };
    for (const f of files) {
      if (f.risk === 'app-bundle')  riskCounts.appBundle++;
      else if (f.risk === 'system')       riskCounts.system++;
      else if (f.risk === 'build-cache')  riskCounts.buildCache++;
      else if (f.risk === 'in-use')       riskCounts.inUse++;
      else if (f.risk)                    riskCounts.other++;
    }

    const now = Date.now();
    const topFiles = files.slice(0, 15).map(f => ({
      name: f.name,
      path: f.path,
      size: f.size,
      type: f.type,
      ageDays: Math.round((now - f.mtime) / 86_400_000),
      risk: f.risk,
    }));

    return {
      dirPath,
      totalFiles: files.length,
      totalSizeBytes,
      timestamp: scanTimestamp,
      recommendations: displayedRecs.map(r => ({
        title:       r.title,
        description: r.description,
        type:        r.type,
        sizeBytes:   r.sizeBytes,
        fileCount:   r.files.length,
      })),
      riskCounts,
      topFiles,
    };
  }, [files, dirPath, scanTimestamp, displayedRecs]);

  return {
    files,
    displayedRecs,
    isScanning,
    scanProgress,
    scan,
    enhanceWithAI,
    removeFiles,
    skipRec,
    cacheLoaded,
    scanContext,
  };
}
