import { useState, useCallback, useEffect, useMemo, startTransition } from 'react';
import { FileMeta, Recommendation, ScanContext } from '../../shared/types';

export function useStorage() {
  const [files, setFiles] = useState<FileMeta[]>([]);
  const [ruleRecs, setRuleRecs] = useState<Recommendation[]>([]);
  const [aiEnhancedRecs, setAiEnhancedRecs] = useState<Recommendation[]>([]);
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
  const checkInUse = useCallback(async (fileList: FileMeta[]) => {
    try {
      const inUsePaths = await window.storeSmartAPI.checkFilesInUse(fileList.map(f => f.path));
      if (!inUsePaths.length) return;

      const inUseSet = new Set(inUsePaths);
      const updated  = fileList.map(f =>
        inUseSet.has(f.path) && !f.risk ? { ...f, risk: 'in-use' as const } : f
      );
      // Refresh recs with the updated risk labels so in-use files are excluded
      const recs = await window.storeSmartAPI.getRuleRecommendations(updated);
      startTransition(() => {
        setFiles(updated);
        setRuleRecs(recs);
      });
    } catch {
      // lsof unavailable or timed out — not critical, ignore silently
    }
  }, []);

  // Restore last scan from disk on mount
  useEffect(() => {
    window.storeSmartAPI.loadScanCache()
      .then(cache => {
        if (cache?.files?.length) {
          startTransition(() => {
            setFiles(cache.files);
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

  const scan = useCallback(async (dirPath: string) => {
    setIsScanning(true);
    setScanProgress(0);

    const progressHandler = (_: any, pct: number) => setScanProgress(pct);
    window.storeSmartAPI.onScanProgress(progressHandler);

    try {
      const result = await window.storeSmartAPI.scanDirectory(dirPath);
      if (result === null) return null; // cancelled
      const { files: fileList, recs } = result;
      const now = Date.now();
      startTransition(() => {
        setFiles(fileList);
        setRuleRecs(recs);
        setAiEnhancedRecs([]);
        setSkippedIds(new Set());
        setDirPath(dirPath);
        setScanTimestamp(now);
      });
      // Fire lsof check in background — will update files + recs when done
      checkInUse(fileList);
    } catch (error) {
      console.error('Scan failed:', error);
    } finally {
      window.storeSmartAPI.offScanProgress(progressHandler);
      setScanProgress(100);
      setIsScanning(false);
    }
  }, [checkInUse]);

  const enhanceWithAI = useCallback(async () => {
    if (!ruleRecs.length) return;
    try {
      const enhanced = await window.storeSmartAPI.enhanceWithAI(ruleRecs);
      setAiEnhancedRecs(enhanced);
    } catch (error) {
      console.error('AI enhancement failed:', error);
    }
  }, [ruleRecs]);

  /** Remove files from state by ID and re-derive rule recs — no re-scan needed. */
  const removeFiles = useCallback(async (ids: Set<string>) => {
    const updated = files.filter(f => !ids.has(f.id));
    setFiles(updated);
    try {
      const recs = await window.storeSmartAPI.getRuleRecommendations(updated);
      setRuleRecs(recs);
      if (aiEnhancedRecs.length) {
        setAiEnhancedRecs(prev =>
          prev
            .map(r => ({ ...r, files: r.files.filter(f => !ids.has(f.id)) }))
            .filter(r => r.files.length > 0)
        );
      }
    } catch (err) {
      console.error('Failed to refresh recommendations:', err);
    }
  }, [files, aiEnhancedRecs]);

  /** Remove a recommendation card for the session (files stay on disk). */
  const skipRec = useCallback((id: string) => {
    setSkippedIds(prev => new Set([...prev, id]));
  }, []);

  const displayedRecs = useMemo(
    () => (aiEnhancedRecs.length > 0 ? aiEnhancedRecs : ruleRecs).filter(r => !skippedIds.has(r.id)),
    [aiEnhancedRecs, ruleRecs, skippedIds]
  );

  /** Builds a compact context object for the AI chat — computed from scan state. */
  const scanContext = useMemo((): ScanContext | null => {
    if (!files.length || !dirPath || !scanTimestamp) return null;

    const totalSizeBytes = files.reduce((s, f) => s + f.size, 0);
    const riskCounts = { appBundle: 0, system: 0, buildCache: 0, inUse: 0 };
    for (const f of files) {
      if (f.risk === 'app-bundle')  riskCounts.appBundle++;
      else if (f.risk === 'system')       riskCounts.system++;
      else if (f.risk === 'build-cache')  riskCounts.buildCache++;
      else if (f.risk === 'in-use')       riskCounts.inUse++;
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
