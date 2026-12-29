/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SITE_TITLE?: string;
  readonly VITE_DEFAULT_PLAYLIST?: string;
  readonly VITE_SOURCE_URL?: string;
  readonly VITE_PLAYBACK_SERVICE_URL?: string;
  readonly VITE_PLAYBACK_DIRECT_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
