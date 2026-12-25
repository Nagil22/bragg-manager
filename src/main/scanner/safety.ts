import * as os from 'os';
import * as path from 'path';
import { FileRisk } from '../../shared/types';

/** Folders the OS presents as a single document/app. Touching a file inside corrupts the whole thing. */
const PACKAGE_DIR = /\.(photoslibrary|photolibrary|aplibrary|imovielibrary|fcpbundle|tvlibrary|musiclibrary|theater|logicx|band|lrdata|lrlibrary|sparsebundle|backupbundle|bundle|framework|plugin|kext|component|vst3?|xcodeproj|xcworkspace|pages|numbers|key|rtfd|scriv|pvm|vmwarevm|utm)\//i;

/** Regenerable caches/logs the OS and apps rebuild by themselves. */
const CACHE_DIR = /^\/Users\/[^/]+\/Library\/(Caches|Logs)\/(?!com\.apple\.|CloudKit|FamilyCircle)|^[a-z]:\/Users\/[^/]+\/AppData\/Local\/Temp\//i;

/** Forward slashes everywhere so one set of rules covers macOS and Windows. */
const norm = (p: string) => p.replace(/\\/g, '/');

export function isRegenerableCache(filePath: string): boolean {
  return CACHE_DIR.test(norm(filePath));
}

/**
 * Classify a path for deletion/move safety without any I/O.
 * Returns undefined if the file looks like ordinary user content.
 * Errs on the side of protecting: a false "protected" costs some disk space,
 * a false "safe" costs the user their data.
 */
export function classifyRisk(filePath: string, home: string = os.homedir()): FileRisk | undefined {
  const p = norm(filePath);

  if (/\.app\//i.test(p)) return 'app-bundle';

  // macOS / unix system locations
  if (/^\/(System|Library|usr|bin|sbin|etc|var|opt|cores|dev|private)\//.test(p)) return 'system';
  if (/^\/Applications\//.test(p)) return 'app-bundle';

  // Windows system locations (any drive letter)
  if (/^[a-z]:\/(Windows|Recovery|Boot|EFI|PerfLogs|\$[^/]+|System Volume Information|MSOCache)\//i.test(p)) return 'system';
  if (/^[a-z]:\/[^/]+\.(sys|bin|efi)$/i.test(p)) return 'system'; // pagefile.sys, hiberfil.sys
  if (/^[a-z]:\/(Program Files( \(x86\))?|ProgramData)\//i.test(p)) return 'app-bundle';

  // Build caches and package managers
  if (/\/(\.cargo|node_modules|\.npm|DerivedData|\.gradle|\.cocoapods|\.m2|\.venv|venv|__pycache__|build\/intermediates)\//.test(p)) return 'build-cache';
  if (/\/target\/(debug|release|x86_64|aarch64|thumbv|wasm)[^/]*\//.test(p)) return 'build-cache';

  if (PACKAGE_DIR.test(p)) return 'app-data';

  // Old caches/logs are fair game, but only in the well-known locations
  if (isRegenerableCache(p)) return undefined;

  if (/^\/(Users\/[^/]+|Volumes\/.+)\/Library\//.test(p) || p.startsWith(norm(home) + '/Library/')) return 'app-data';
  if (/^[a-z]:\/Users\/[^/]+\/AppData\//i.test(p)) return 'app-data';
  if (/\/(steamapps|Epic Games|Riot Games)\//i.test(p)) return 'app-data';

  // Hidden files and anything inside a hidden folder (.ssh, .config, .git …).
  // .DS_Store is the one exception: Finder recreates it.
  const segments = p.split('/').filter(Boolean);
  const name = segments[segments.length - 1] ?? '';
  if (segments.slice(0, -1).some(s => s.startsWith('.') && s !== '.' && s !== '..')) return 'app-data';
  if (name.startsWith('.') && name !== '.DS_Store') return 'app-data';

  // Program components and settings outside the usual folders
  if (/\.(dll|exe|sys|dylib|so|ocx|drv|msi|ini|plist|lnk|sqlite3?|kdbx|keychain(-db)?|pst|ost|vmdk|vdi|vhdx?|qcow2)$/i.test(name)
      && !/\/(Downloads|Desktop)\/[^/]+\.(exe|msi)$/i.test(p)) return 'app-data';

  return undefined;
}

/** Folders that are never worth walking: already-trashed files and volume bookkeeping. */
const SKIP_DIRS = new Set([
  '.Trash', '.Trashes', '$RECYCLE.BIN', '$Recycle.Bin', 'System Volume Information',
  '.Spotlight-V100', '.fseventsd', '.DocumentRevisions-V100', '.TemporaryItems',
]);
export const shouldSkipDir = (name: string) => SKIP_DIRS.has(name);

const PROJECT_MARKERS = new Set([
  '.git', 'package.json', 'Cargo.toml', 'pyproject.toml', 'go.mod', 'pom.xml', 'build.gradle', 'Gemfile', 'composer.json',
]);
/** True if a folder's entries look like the root of a code project. */
export const isProjectRoot = (names: string[]) => names.some(n => PROJECT_MARKERS.has(n));

/**
 * Turn an AI- or user-suggested folder into a safe path relative to a chosen destination.
 * Drops drive roots ("/Volumes/X", "D:") and any "." / ".." parts.
 */
export function toRelativeFolder(suggested: string | undefined): string {
  if (!suggested) return '';
  let parts = suggested.replace(/\\/g, '/').split('/').map(s => s.trim()).filter(Boolean);
  if (parts[0]?.toLowerCase() === 'volumes') parts = parts.slice(2);
  else if (/^[a-z]:$/i.test(parts[0] ?? '')) parts = parts.slice(1);
  return path.join(...['', ...parts
    .filter(s => !/^\.+$/.test(s) && s !== '~')
    .map(s => s.replace(/[<>:"|?*\x00-\x1f]/g, '_'))
    .slice(0, 4)]);
}
