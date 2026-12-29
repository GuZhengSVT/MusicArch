import { useSyncExternalStore } from 'react';
import { playerEngine } from './playerEngine';
import type { PlayerStateSnapshot, PlayerTimeSnapshot } from '../types/music';

export function usePlayerState(): PlayerStateSnapshot {
  return useSyncExternalStore(
    playerEngine.subscribeState,
    playerEngine.getState,
    playerEngine.getState
  );
}

export function usePlayerTime(): PlayerTimeSnapshot {
  return useSyncExternalStore(
    playerEngine.subscribeTime,
    playerEngine.getTime,
    playerEngine.getTime
  );
}
