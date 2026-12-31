import { LiveUpdate } from '@capawesome/capacitor-live-update';
import { getElectronBridge, isNativePlatform } from './native';

export type OtaPhase = 'checking' | 'downloading' | 'applying' | 'error' | 'ready';

export interface OtaUiState {
  phase: OtaPhase;
  progress: number;
}

export type OtaResult = 'updated' | 'current' | 'error';

const RELEASES_URL =
  'https://api.github.com/repos/devimagepubplus-ai/ROOST/releases?per_page=30';
const ATTEMPT_KEY = 'roost.otaAttemptedBundle';
// 6 s : sur réseau lent, 2,5 s faisait échouer le contrôle et l'app
// restait durablement sur un ancien bundle.
const CHECK_TIMEOUT_MS = 6000;

function bundleNumber(id: string): number {
  const m = id.match(/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) : 0;
}

function builtinNumber(): number {
  const n = Number((import.meta as unknown as { env?: { VITE_ROOST_BUILD?: string } }).env?.VITE_ROOST_BUILD);
  return n > 0 ? n : 0;
}

interface ReleaseLike {
  tag_name?: string;
  assets?: Array<{ name: string; browser_download_url: string }>;
}

async function runAndroidOta(
  onState: (s: OtaUiState) => void,
  reloadOnApply = true
): Promise<OtaResult> {
  let handle: { remove: () => Promise<void> } | null = null;
  try {
    const current = await LiveUpdate.getCurrentBundle().catch(() => null);
    const currentId = current?.bundleId ?? '';
    const currentNum = bundleNumber(currentId) || builtinNumber();

    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), CHECK_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(RELEASES_URL, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: ctrl.signal
      });
    } finally {
      window.clearTimeout(timer);
    }
    if (!res.ok) {
      await LiveUpdate.ready().catch(() => undefined);
      return 'current';
    }
    const releases = (await res.json()) as ReleaseLike[];
    let latest: { bundleId: string; num: number; url: string } | null = null;
    for (const rel of releases) {
      if (!rel.tag_name?.startsWith('android-test-')) continue;
      const asset = (rel.assets || []).find((a) => a.name === 'roost-web.zip');
      if (asset) {
        latest = {
          bundleId: rel.tag_name,
          num: bundleNumber(rel.tag_name),
          url: asset.browser_download_url
        };
      }
      break;
    }

    if (!latest || latest.num <= currentNum) {
      try {
        if (latest && localStorage.getItem(ATTEMPT_KEY) === latest.bundleId) {
          localStorage.removeItem(ATTEMPT_KEY);
        }
      } catch {
      }
      await LiveUpdate.ready().catch(() => undefined);
      return 'current';
    }

    let attempted = '';
    try {
      attempted = localStorage.getItem(ATTEMPT_KEY) || '';
    } catch {
    }
    if (attempted === latest.bundleId && currentId !== latest.bundleId) {
      await LiveUpdate.ready().catch(() => undefined);
      return 'current';
    }

    onState({ phase: 'downloading', progress: 0 });
    handle = await LiveUpdate.addListener('downloadBundleProgress', (e) => {
      onState({
        phase: 'downloading',
        progress: Math.min(1, Math.max(0, e.progress || 0))
      });
    }).catch(() => null);

    await LiveUpdate.downloadBundle({ url: latest.url, bundleId: latest.bundleId });
    onState({ phase: 'applying', progress: 1 });
    try {
      localStorage.setItem(ATTEMPT_KEY, latest.bundleId);
    } catch {
    }
    await LiveUpdate.setNextBundle({ bundleId: latest.bundleId });
    if (reloadOnApply) {
      await LiveUpdate.reload().catch(() => undefined);
    }
    return 'updated';
  } catch {
    try {
      localStorage.removeItem(ATTEMPT_KEY);
    } catch {
    }
    onState({ phase: 'error', progress: 0 });
    return 'error';
  } finally {
    if (handle) {
      await handle.remove().catch(() => undefined);
    }
  }
}

async function runElectronOta(
  onState: (s: OtaUiState) => void
): Promise<OtaResult> {
  const bridge = getElectronBridge();
  if (!bridge) return 'current';
  let info: { version: string } | null = null;
  try {
    info = await Promise.race([
      bridge.checkForUpdates(),
      new Promise<null>((resolve) =>
        window.setTimeout(() => resolve(null), CHECK_TIMEOUT_MS)
      )
    ]);
  } catch {
    return 'current';
  }
  if (!info) return 'current';
  onState({ phase: 'downloading', progress: 0 });
  const off = bridge.onUpdateProgress((d) => {
    onState({
      phase: 'downloading',
      progress: Math.min(1, Math.max(0, (d.percent || 0) / 100))
    });
  });
  try {
    await bridge.downloadUpdate();
    onState({ phase: 'applying', progress: 1 });
    off();
    bridge.quitAndInstallUpdate();
    return 'updated';
  } catch {
    off();
    onState({ phase: 'error', progress: 0 });
    return 'error';
  }
}

/** Télécharge un bundle plus récent sans recharger (appliqué au prochain lancement). */
export async function runBackgroundOta(): Promise<OtaResult> {
  if (!isNativePlatform() || getElectronBridge()) return 'current';
  return runAndroidOta(() => undefined, false);
}

export async function runStartupOta(
  onState: (s: OtaUiState) => void
): Promise<OtaResult> {
  if (getElectronBridge()) return runElectronOta(onState);
  if (isNativePlatform()) return runAndroidOta(onState);
  return 'current';
}
